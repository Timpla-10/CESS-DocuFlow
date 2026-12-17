const path = require('path');
const {
  ALLOWED_OFFICIAL_SIGNATORY_ROLES,
  OFFICE_LABELS,
  BLANK_LINE_PLACEHOLDER_RE: OFFICIAL_BLANK_LINE_RE,
  PREPARED_BY_HEADING_RE,
  DATE_SIGNED_LINE_RE,
  sanitizeSignatureDataUrl,
  isOfficialHeadingLine,
  isOfficialRoleLine,
  classifyOfficialRoleFromLines,
  formatSignatoryDate,
} = require('./officialSignatoryRules');

let JSZip = null;
let DOMParser = null;
try {
  JSZip = require('jszip');
  ({ DOMParser } = require('@xmldom/xmldom'));
} catch {
  JSZip = null;
  DOMParser = null;
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const SAFE_HEX_RE = /^[0-9a-fA-F]{6}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function sanitizePreparedBy(preparedBy) {
  if (!preparedBy || typeof preparedBy !== 'object') return null;
  const name = String(preparedBy.name || '').trim().slice(0, 160);
  const rawSig = typeof preparedBy.signatureUrl === 'string'
    ? preparedBy.signatureUrl.trim().replace(/\s+/g, '')
    : '';
  const signatureUrl = rawSig && SAFE_DATA_IMAGE_RE.test(rawSig) ? rawSig : null;
  if (!name && !signatureUrl) return null;
  return { name, signatureUrl };
}

function htmlToPlainText(fragment) {
  return String(fragment || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

function buildPreparedBySignatoryHtml(preparedBy, { includeName = true } = {}) {
  const safeName = preparedBy.name ? escapeHtml(preparedBy.name) : '';
  const sigHtml = preparedBy.signatureUrl
    ? `<div class="doc-prepared-sig-wrap"><img src="${preparedBy.signatureUrl}" alt="Signature of ${safeName || 'Faculty'}" class="doc-prepared-sig-img" /></div>`
    : '';
  const nameHtml = includeName && safeName
    ? `<p class="doc-prepared-name">${safeName}</p>`
    : '';
  if (!sigHtml && !nameHtml) return '';
  return `<div class="doc-prepared-signatory">${sigHtml}${nameHtml}</div>`;
}

const PREPARED_BY_LABEL_RE = /^prepared\s+by\s*:?/i;
const ALT_FACULTY_SIGNATORY_LABEL_RE = /^(?:submitted|requested)\s+by\s*:?/i;
const OTHER_SIGNATORY_LABEL_RE =
  /^(?:reviewed|approved|noted|endorsed|checked|verified|concurred|recommending\s+approval)\s*(?:by)?\s*:?/i;
const ROLE_OR_DATE_LINE_RE =
  /^(?:faculty|instructor|professor|teacher|requester|proponent|date(?:\s+signed)?\s*:)/i;
const BLANK_LINE_PLACEHOLDER_RE = /^[_\-\u2013\u2014.\s]{4,}$/;

function injectPreparedByIntoParts(parts, preparedBy, { labelRe = PREPARED_BY_LABEL_RE, stopAtTables = false } = {}) {
  if (!preparedBy || !Array.isArray(parts) || parts.length === 0) {
    return { injected: false, parts };
  }
  const plains = parts.map((part) => {
    if (stopAtTables && /<div class="table-scroll">|<table\b/i.test(part)) return '__TABLE__';
    return htmlToPlainText(part);
  });
  const labelIdx = plains.findIndex((txt) => txt !== '__TABLE__' && labelRe.test(txt));
  if (labelIdx === -1) {
    return { injected: false, parts };
  }

  const nextParts = [...parts];

  // Look for a blank signature placeholder line (e.g. "____________________________________") after the label
  let placeholderIdx = -1;
  let existingNameIdx = -1;
  for (let i = labelIdx + 1; i < plains.length; i += 1) {
    const txt = plains[i];
    if (!txt) continue;
    if (txt === '__TABLE__') break;
    if (OTHER_SIGNATORY_LABEL_RE.test(txt) || ROLE_OR_DATE_LINE_RE.test(txt)) break;
    if (BLANK_LINE_PLACEHOLDER_RE.test(txt)) {
      placeholderIdx = i;
      break;
    }
    existingNameIdx = i;
    break;
  }

  if (placeholderIdx !== -1) {
    const block = buildPreparedBySignatoryHtml(preparedBy, { includeName: true });
    if (block) nextParts.splice(placeholderIdx, 1, block);
    return { injected: true, parts: nextParts };
  }

  if (existingNameIdx !== -1) {
    // Faculty already typed their name; place their signature directly above it without duplicating the name
    const sigOnly = buildPreparedBySignatoryHtml(preparedBy, { includeName: false });
    if (sigOnly) nextParts.splice(existingNameIdx, 0, sigOnly);
    return { injected: true, parts: nextParts };
  }

  // No placeholder or name between label and role/date -> insert signature + name right after label
  const block = buildPreparedBySignatoryHtml(preparedBy, { includeName: true });
  if (block) nextParts.splice(labelIdx + 1, 0, block);
  return { injected: true, parts: nextParts };
}

function sanitizeOfficialSignatories(officialSignatories) {
  const byRole = new Map();
  if (!Array.isArray(officialSignatories)) return byRole;
  for (const item of officialSignatories) {
    if (!item || typeof item !== 'object') continue;
    const role = String(item.role || '').trim().toLowerCase();
    if (!ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(role)) continue;
    if (item.status && item.status !== 'signed') continue;
    const name = String(item.signerName || item.name || '').trim().slice(0, 160);
    const signatureUrl = sanitizeSignatureDataUrl(item.signatureUrl || item.image);
    const signedAt = item.signedAt || item.signed_at || null;
    if (!name && !signatureUrl) continue;
    byRole.set(role, {
      role,
      officeLabel: item.officeLabel || OFFICE_LABELS[role] || role,
      name,
      signatureUrl,
      signedAt,
    });
  }
  return byRole;
}

function fillDateSignedPart(partHtml, formattedDate) {
  if (!formattedDate) return partHtml;
  const plain = htmlToPlainText(partHtml);
  if (!DATE_SIGNED_LINE_RE.test(plain)) return partHtml;
  // Only replace when the Date Signed line is blank or ends with an underline placeholder
  if (!/date(?:\s+signed)?\s*:\s*[_\-\u2013\u2014.\s]*$/i.test(plain)) return partHtml;
  const prefix = plain.match(/^(date(?:\s+signed)?\s*:)/i)?.[1] || 'Date Signed:';
  return `<p class="doc-official-date">${escapeHtml(prefix)} <span class="doc-official-date-val">${escapeHtml(formattedDate)}</span></p>`;
}

function buildInteractiveSignButtonHtml(role) {
  const label = OFFICE_LABELS[role] || 'Official';
  return (
    `<div class="doc-sign-here-wrap">` +
    `<button type="button" class="doc-sign-here-btn" data-sign-role="${escapeHtml(role)}">` +
    `&#9997; Click to Sign Here (${escapeHtml(label)})` +
    `</button></div>`
  );
}

function injectOfficialSignatoryIntoCellParts(
  cellParts,
  signedOfficialsByRole,
  injectedRoles,
  interactiveSignRole = null
) {
  const hasSigned = Boolean(signedOfficialsByRole && signedOfficialsByRole.size > 0);
  const hasInteractive = Boolean(
    interactiveSignRole &&
      ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(interactiveSignRole) &&
      !signedOfficialsByRole?.has(interactiveSignRole)
  );
  if ((!hasSigned && !hasInteractive) || !Array.isArray(cellParts) || cellParts.length === 0) {
    return { injected: false, parts: cellParts };
  }
  const plains = cellParts.map(htmlToPlainText);
  const role = classifyOfficialRoleFromLines(plains);
  if (!role || injectedRoles.has(role)) {
    return { injected: false, parts: cellParts };
  }

  const isSignedTarget = Boolean(signedOfficialsByRole?.has(role));
  const isInteractiveTarget = !isSignedTarget && hasInteractive && role === interactiveSignRole;
  if (!isSignedTarget && !isInteractiveTarget) {
    return { injected: false, parts: cellParts };
  }

  const nextParts = [...cellParts];
  const headingIdx = plains.findIndex((txt) => isOfficialHeadingLine(txt));
  const searchStart = headingIdx !== -1 ? headingIdx + 1 : 0;

  let placeholderIdx = -1;
  let existingNameIdx = -1;
  let roleLineIdx = -1;

  for (let i = searchStart; i < plains.length; i += 1) {
    const txt = plains[i];
    if (!txt) continue;
    if (isOfficialRoleLine(txt)) {
      if (roleLineIdx === -1) roleLineIdx = i;
      continue;
    }
    if (OFFICIAL_BLANK_LINE_RE.test(txt)) {
      if (placeholderIdx === -1) placeholderIdx = i;
      break;
    }
    if (existingNameIdx === -1) {
      existingNameIdx = i;
      break;
    }
  }

  if (isInteractiveTarget) {
    const btnHtml = buildInteractiveSignButtonHtml(role);
    if (placeholderIdx !== -1) {
      nextParts.splice(placeholderIdx, 0, btnHtml);
    } else if (existingNameIdx !== -1) {
      nextParts.splice(existingNameIdx, 0, btnHtml);
    } else {
      const insertAt = headingIdx !== -1 ? headingIdx + 1 : roleLineIdx !== -1 ? roleLineIdx : nextParts.length;
      nextParts.splice(insertAt, 0, btnHtml);
    }
    injectedRoles.add(role);
    return { injected: true, interactive: true, role, parts: nextParts };
  }

  const official = signedOfficialsByRole.get(role);
  const formattedDate = formatSignatoryDate(official.signedAt);

  // Fill blank Date Signed line if present in this cell
  if (formattedDate) {
    for (let i = 0; i < nextParts.length; i += 1) {
      if (DATE_SIGNED_LINE_RE.test(plains[i])) {
        nextParts[i] = fillDateSignedPart(nextParts[i], formattedDate);
      }
    }
  }

  if (placeholderIdx !== -1) {
    const block = buildPreparedBySignatoryHtml(official, { includeName: true });
    if (block) nextParts.splice(placeholderIdx, 1, block);
    injectedRoles.add(role);
    return { injected: true, role, parts: nextParts };
  }

  if (existingNameIdx !== -1) {
    // Official's name is already pre-typed in the Word cell (e.g. "EMMYLOU A. EMPERADOR, PhD"):
    // place their e-signature directly above their printed name without duplicating the name!
    const sigOnly = buildPreparedBySignatoryHtml(official, { includeName: false });
    if (sigOnly) nextParts.splice(existingNameIdx, 0, sigOnly);
    injectedRoles.add(role);
    return { injected: true, role, parts: nextParts };
  }

  const insertAt = headingIdx !== -1 ? headingIdx + 1 : roleLineIdx !== -1 ? roleLineIdx : nextParts.length;
  const block = buildPreparedBySignatoryHtml(official, { includeName: true });
  if (block) nextParts.splice(insertAt, 0, block);
  injectedRoles.add(role);
  return { injected: true, role, parts: nextParts };
}

function injectOfficialSignatoriesIntoBodyParts(
  bodyParts,
  signedOfficialsByRole,
  injectedRoles,
  interactiveSignRole = null
) {
  const targetRoles = new Set(signedOfficialsByRole ? Array.from(signedOfficialsByRole.keys()) : []);
  if (
    interactiveSignRole &&
    ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(interactiveSignRole) &&
    !targetRoles.has(interactiveSignRole)
  ) {
    targetRoles.add(interactiveSignRole);
  }
  if (targetRoles.size === 0 || !Array.isArray(bodyParts) || bodyParts.length === 0) {
    return bodyParts;
  }

  let nextParts = [...bodyParts];

  // Iterate through remaining uninjected roles and match standalone paragraph blocks
  for (const role of targetRoles) {
    if (injectedRoles.has(role)) continue;

    const plains = nextParts.map((part) => {
      if (/<div class="table-scroll">|<table\b/i.test(part)) return '__TABLE__';
      return htmlToPlainText(part);
    });

    for (let i = 0; i < plains.length; i += 1) {
      const txt = plains[i];
      if (!txt || txt === '__TABLE__') continue;
      if (!isOfficialHeadingLine(txt) && !isOfficialRoleLine(txt)) continue;

      const windowIndices = [i];
      if (isOfficialHeadingLine(txt)) {
        for (let j = i + 1; j < plains.length && windowIndices.length < 5; j += 1) {
          const nxt = plains[j];
          if (!nxt) continue;
          if (nxt === '__TABLE__' || isOfficialHeadingLine(nxt) || PREPARED_BY_HEADING_RE.test(nxt)) break;
          windowIndices.push(j);
        }
      } else {
        const prevIndices = [];
        for (let j = i - 1; j >= 0 && prevIndices.length < 2; j -= 1) {
          const prev = plains[j];
          if (!prev) continue;
          if (prev === '__TABLE__' || PREPARED_BY_HEADING_RE.test(prev)) break;
          prevIndices.unshift(j);
          if (isOfficialHeadingLine(prev)) break;
        }
        windowIndices.unshift(...prevIndices);
      }

      const windowTexts = windowIndices.map((idx) => plains[idx]);
      if (classifyOfficialRoleFromLines(windowTexts) !== role) continue;

      const sliceStart = windowIndices[0];
      const sliceEnd = windowIndices[windowIndices.length - 1];
      const subParts = nextParts.slice(sliceStart, sliceEnd + 1);
      const res = injectOfficialSignatoryIntoCellParts(
        subParts,
        signedOfficialsByRole,
        injectedRoles,
        interactiveSignRole
      );
      if (res.injected) {
        nextParts = [
          ...nextParts.slice(0, sliceStart),
          ...res.parts,
          ...nextParts.slice(sliceEnd + 1),
        ];
        break;
      }
    }
  }

  return nextParts;
}

function injectPreparedByIntoCellParts(cellParts, preparedBy, labelRe = PREPARED_BY_LABEL_RE) {
  return injectPreparedByIntoParts(cellParts, preparedBy, { labelRe, stopAtTables: false });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

function firstChild(node, tagName) {
  if (!node) return null;
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && c.tagName === tagName) return c;
  }
  return null;
}

function parseBoolProp(prNode, tagName) {
  const el = firstChild(prNode, tagName);
  if (!el) return null;
  const val = (el.getAttribute('w:val') || '').toLowerCase();
  if (val === '0' || val === 'false' || val === 'none' || val === 'off') return false;
  return true;
}

function getImageDimensions(buf, mimeType) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  // PNG signature + IHDR chunk
  if (
    mimeType === 'image/png' ||
    (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  // GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }
  // JPEG SOF0 / SOF1 / SOF2 markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        if (width > 0 && height > 0) return { width, height };
        break;
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
      } else {
        const segLen = buf.readUInt16BE(i + 2);
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  }
  return null;
}

function mapFontFamily(rawFont) {
  const f = String(rawFont || '').trim();
  if (!f) return null;
  const lower = f.toLowerCase();
  if (lower.includes('corsiva') || lower.includes('script') || lower.includes('calligraph')) {
    return "'Monotype Corsiva', 'Apple Chancery', 'Book Antiqua', Georgia, serif";
  }
  if (lower.includes('palatino') || lower.includes('book antiqua') || lower.includes('garamond')) {
    return "'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, serif";
  }
  if (lower.includes('times') || lower.includes('cambria') || lower.includes('georgia')) {
    return "'Times New Roman', Cambria, Georgia, serif";
  }
  if (lower.includes('courier') || lower.includes('consolas') || lower.includes('mono')) {
    return "'Consolas', 'Courier New', monospace";
  }
  if (lower.includes('calibri') || lower.includes('arial') || lower.includes('segoe') || lower.includes('helvetica')) {
    return "Calibri, 'Segoe UI', Arial, sans-serif";
  }
  return null;
}

function toRoman(num, lower = false) {
  const table = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let n = Math.max(1, Math.min(3999, Math.floor(num)));
  let out = '';
  for (const [val, sym] of table) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return lower ? out.toLowerCase() : out;
}

function toAlpha(num, lower = false) {
  let n = Math.max(1, Math.floor(num));
  let out = '';
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return lower ? out.toLowerCase() : out;
}

function formatListMarker(lvlDef, count) {
  if (!lvlDef) return `${count}. `;
  const fmt = (lvlDef.numFmt || 'decimal').toLowerCase();
  if (fmt === 'bullet') {
    return '• ';
  }
  if (fmt === 'none') return '';
  let formatted = String(count);
  if (fmt === 'lowerletter') formatted = toAlpha(count, true);
  else if (fmt === 'upperletter') formatted = toAlpha(count, false);
  else if (fmt === 'lowerroman') formatted = toRoman(count, true);
  else if (fmt === 'upperroman') formatted = toRoman(count, false);
  const tmpl = lvlDef.lvlText || `%${(lvlDef.ilvl || 0) + 1}.`;
  return `${tmpl.replace(/%\d+/g, formatted)} `;
}

function parseXmlDoc(xmlString) {
  if (!xmlString || !DOMParser) return null;
  const parser = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: () => {},
      fatalError: () => {},
    },
  });
  return parser.parseFromString(xmlString, 'application/xml');
}

async function loadRelsMap(zip, relsPath) {
  const map = new Map();
  const file = zip.file(relsPath);
  if (!file) return map;
  const xml = await file.async('string');
  const doc = parseXmlDoc(xml);
  if (!doc) return map;
  const rels = doc.getElementsByTagName('Relationship');
  for (let i = 0; i < rels.length; i += 1) {
    const el = rels[i];
    const id = el.getAttribute('Id');
    const target = el.getAttribute('Target');
    const type = el.getAttribute('Type') || '';
    if (id && target) {
      map.set(id, { target, type });
    }
  }
  return map;
}

function resolveWordTargetPath(target) {
  if (!target) return null;
  const clean = String(target).replace(/\\/g, '/').replace(/^\/+/, '');
  if (clean.startsWith('word/')) return clean;
  if (clean.startsWith('../')) return clean.replace(/^(\.\.\/)+/, '');
  return `word/${clean}`;
}

async function parseNumberingMap(zip) {
  const file = zip.file('word/numbering.xml');
  if (!file) return { numToAbstract: new Map(), abstractLevels: new Map() };
  const xml = await file.async('string');
  const doc = parseXmlDoc(xml);
  if (!doc) return { numToAbstract: new Map(), abstractLevels: new Map() };

  const abstractLevels = new Map();
  const abstracts = doc.getElementsByTagName('w:abstractNum');
  for (let i = 0; i < abstracts.length; i += 1) {
    const abs = abstracts[i];
    const absId = abs.getAttribute('w:abstractNumId');
    if (!absId) continue;
    const levels = new Map();
    const lvls = childElements(abs, 'w:lvl');
    for (const lvl of lvls) {
      const ilvl = Number(lvl.getAttribute('w:ilvl') || 0);
      const numFmt = firstChild(lvl, 'w:numFmt')?.getAttribute('w:val') || 'decimal';
      const lvlText = firstChild(lvl, 'w:lvlText')?.getAttribute('w:val') || '';
      const start = Number(firstChild(lvl, 'w:start')?.getAttribute('w:val') || 1);
      levels.set(ilvl, { ilvl, numFmt, lvlText, start });
    }
    abstractLevels.set(absId, levels);
  }

  const numToAbstract = new Map();
  const nums = doc.getElementsByTagName('w:num');
  for (let i = 0; i < nums.length; i += 1) {
    const num = nums[i];
    const numId = num.getAttribute('w:numId');
    const absRef = firstChild(num, 'w:abstractNumId')?.getAttribute('w:val');
    if (numId && absRef) numToAbstract.set(numId, absRef);
  }

  return { numToAbstract, abstractLevels };
}

async function parseStylesMap(zip) {
  const styles = new Map();
  const file = zip.file('word/styles.xml');
  if (!file) return styles;
  const xml = await file.async('string');
  const doc = parseXmlDoc(xml);
  if (!doc) return styles;

  const styleNodes = doc.getElementsByTagName('w:style');
  for (let i = 0; i < styleNodes.length; i += 1) {
    const s = styleNodes[i];
    const id = s.getAttribute('w:styleId');
    if (!id) continue;
    const name = firstChild(s, 'w:name')?.getAttribute('w:val') || id;
    const pPr = firstChild(s, 'w:pPr');
    const rPr = firstChild(s, 'w:rPr');
    const jc = pPr ? firstChild(pPr, 'w:jc')?.getAttribute('w:val') || null : null;
    const bold = rPr ? parseBoolProp(rPr, 'w:b') : null;
    const italic = rPr ? parseBoolProp(rPr, 'w:i') : null;
    const szRaw = rPr ? firstChild(rPr, 'w:sz')?.getAttribute('w:val') : null;
    const colorRaw = rPr ? firstChild(rPr, 'w:color')?.getAttribute('w:val') : null;
    styles.set(id, {
      name,
      jc,
      bold,
      italic,
      szPt: szRaw && Number.isFinite(Number(szRaw)) ? Number(szRaw) / 2 : null,
      color: colorRaw && SAFE_HEX_RE.test(colorRaw) ? `#${colorRaw}` : null,
    });
  }
  return styles;
}

function formatTextPreservingColumns(rawText) {
  // Preserve multi-space runs (e.g. Transmutation Table aligned columns) while letting normal single spaces wrap.
  const escaped = escapeHtml(rawText);
  return escaped.replace(/ {2,}/g, (spaces) => '&nbsp;'.repeat(spaces.length - 1) + ' ');
}

function getBlipAndCropFromDrawing(drawingEl) {
  if (!drawingEl) return null;
  const blips = drawingEl.getElementsByTagName('a:blip');
  if (!blips || blips.length === 0) return null;
  const rId = blips[0].getAttribute('r:embed');
  if (!rId) return null;

  const srcRects = drawingEl.getElementsByTagName('a:srcRect');
  const srcRectEl = srcRects && srcRects.length > 0 ? srcRects[0] : null;
  const crop = srcRectEl
    ? {
        t: Number(srcRectEl.getAttribute('t') || 0),
        b: Number(srcRectEl.getAttribute('b') || 0),
        l: Number(srcRectEl.getAttribute('l') || 0),
        r: Number(srcRectEl.getAttribute('r') || 0),
      }
    : null;

  const extents = drawingEl.getElementsByTagName('wp:extent');
  const extentEl = extents && extents.length > 0 ? extents[0] : null;
  const cx = extentEl ? Number(extentEl.getAttribute('cx') || 0) : 0;
  const cy = extentEl ? Number(extentEl.getAttribute('cy') || 0) : 0;

  return { rId, crop, cx, cy };
}

async function loadMediaAsset(zip, relsMap, rId, mediaCache) {
  const rel = relsMap.get(rId);
  if (!rel) return null;
  const entryPath = resolveWordTargetPath(rel.target);
  if (!entryPath) return null;
  if (mediaCache.has(entryPath)) return mediaCache.get(entryPath);

  const file = zip.file(entryPath);
  if (!file) return null;
  const ext = path.extname(entryPath).toLowerCase();
  const mimeType = MIME_BY_EXT[ext];
  if (!mimeType) return null;

  const buf = await file.async('nodebuffer');
  const dims = getImageDimensions(buf, mimeType);
  const asset = {
    entryPath,
    mimeType,
    dataUri: `data:${mimeType};base64,${buf.toString('base64')}`,
    width: dims?.width || null,
    height: dims?.height || null,
  };
  mediaCache.set(entryPath, asset);
  return asset;
}

function renderBannerImageHtml(asset, crop, role = 'header') {
  if (!asset) return '';
  // Skip invisible 1x1 / 2x2 spacer images
  if (asset.width && asset.height && asset.width <= 2 && asset.height <= 2) return '';

  const tFrac = crop ? Math.max(0, Math.min(0.98, crop.t / 100000)) : 0;
  const bFrac = crop ? Math.max(0, Math.min(0.98, crop.b / 100000)) : 0;
  const lFrac = crop ? Math.max(0, Math.min(0.98, crop.l / 100000)) : 0;
  const rFrac = crop ? Math.max(0, Math.min(0.98, crop.r / 100000)) : 0;
  const hasCrop = tFrac > 0.005 || bFrac > 0.005 || lFrac > 0.005 || rFrac > 0.005;

  if (hasCrop && asset.width && asset.height) {
    const visW = Math.max(0.02, 1 - lFrac - rFrac);
    const visH = Math.max(0.02, 1 - tFrac - bFrac);
    const aspectW = Math.round(asset.width * visW);
    const aspectH = Math.round(asset.height * visH);
    const imgWidthPct = ((1 / visW) * 100).toFixed(3);
    const leftPct = (-(lFrac / visW) * 100).toFixed(3);
    const topPct = (-(tFrac / visH) * 100).toFixed(3);
    return (
      `<div class="doc-chrome doc-chrome-${role}" style="aspect-ratio: ${aspectW} / ${aspectH};">` +
      `<img src="${asset.dataUri}" alt="Document ${role}" style="position:absolute;width:${imgWidthPct}%;max-width:none;height:auto;left:${leftPct}%;top:${topPct}%;" />` +
      `</div>`
    );
  }

  return `<div class="doc-chrome-plain doc-chrome-${role}"><img src="${asset.dataUri}" alt="Document ${role}" /></div>`;
}

function renderInlineImageHtml(asset, drawingInfo) {
  if (!asset) return '';
  if (asset.width && asset.height && asset.width <= 2 && asset.height <= 2) return '';
  // EMU -> px: 1 inch = 914400 EMU = 96 px -> divide by 9525
  const widthPx = drawingInfo?.cx ? Math.round(drawingInfo.cx / 9525) : null;
  const style = widthPx && widthPx >= 16 && widthPx <= 1100 ? ` style="width:${widthPx}px;max-width:100%;height:auto;"` : '';
  return `<img src="${asset.dataUri}" alt="" class="doc-inline-img"${style} />`;
}

async function renderHeaderOrFooter(zip, partPath, relsPath, role, ctx) {
  const file = zip.file(partPath);
  if (!file) return '';
  const xml = await file.async('string');
  const doc = parseXmlDoc(xml);
  if (!doc) return '';

  const relsMap = await loadRelsMap(zip, relsPath);
  const parts = [];
  const drawings = doc.getElementsByTagName('w:drawing');
  const seenAssets = new Set();

  for (let i = 0; i < drawings.length; i += 1) {
    const info = getBlipAndCropFromDrawing(drawings[i]);
    if (!info) continue;
    const asset = await loadMediaAsset(zip, relsMap, info.rId, ctx.mediaCache);
    if (!asset) continue;
    const key = `${asset.entryPath}:${JSON.stringify(info.crop)}`;
    if (seenAssets.has(key)) continue;
    seenAssets.add(key);
    const html = renderBannerImageHtml(asset, info.crop, role);
    if (html) parts.push(html);
  }

  // Also capture any meaningful text paragraphs in header/footer (skipping drawing anchor numbers)
  const root = doc.documentElement;
  for (const child of childElements(root, 'w:p')) {
    const textHtml = await renderParagraph(child, { ...ctx, relsMap, skipDrawings: true });
    if (textHtml && !/^<p[^>]*>(?:&nbsp;|\s)*<\/p>$/.test(textHtml)) {
      parts.push(`<div class="doc-chrome-text doc-chrome-${role}-text">${textHtml}</div>`);
    }
  }

  return parts.join('\n');
}

async function renderRunContent(runEl, ctx) {
  const rPr = firstChild(runEl, 'w:rPr');
  let bold = rPr ? parseBoolProp(rPr, 'w:b') : null;
  let italic = rPr ? parseBoolProp(rPr, 'w:i') : null;
  const underlineEl = rPr ? firstChild(rPr, 'w:u') : null;
  const underline = Boolean(
    underlineEl && (underlineEl.getAttribute('w:val') || 'single').toLowerCase() !== 'none'
  );
  const strike = Boolean(rPr && parseBoolProp(rPr, 'w:strike'));
  const vertAlign = rPr ? firstChild(rPr, 'w:vertAlign')?.getAttribute('w:val') || null : null;
  const colorRaw = rPr ? firstChild(rPr, 'w:color')?.getAttribute('w:val') : null;
  const szRaw = rPr ? firstChild(rPr, 'w:sz')?.getAttribute('w:val') : null;
  const rFonts = rPr ? firstChild(rPr, 'w:rFonts') : null;
  const fontRaw = rFonts ? (rFonts.getAttribute('w:ascii') || rFonts.getAttribute('w:hAnsi') || '') : '';
  const fontFamily = mapFontFamily(fontRaw);

  if (bold === null && ctx.inheritedBold) bold = true;
  if (italic === null && ctx.inheritedItalic) italic = true;

  const chunks = [];
  for (let c = runEl.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    const tag = c.tagName;
    if (tag === 'w:t') {
      chunks.push(formatTextPreservingColumns(c.textContent || ''));
    } else if (tag === 'w:br') {
      chunks.push('<br />');
    } else if (tag === 'w:tab') {
      chunks.push('<span class="doc-tab"></span>');
    } else if (tag === 'w:noBreakHyphen') {
      chunks.push('&#8209;');
    } else if (tag === 'w:drawing' && !ctx.skipDrawings) {
      const rendered = await renderDrawingElement(c, ctx);
      if (rendered) chunks.push(rendered);
    } else if (tag === 'mc:AlternateContent' && !ctx.skipDrawings) {
      // Only take <mc:Choice> (or <mc:Fallback> if no Choice) to prevent duplicate rendering
      const choice = firstChild(c, 'mc:Choice') || firstChild(c, 'mc:Fallback');
      if (choice) {
        const innerDrawings = childElements(choice, 'w:drawing');
        for (const d of innerDrawings) {
          const rendered = await renderDrawingElement(d, ctx);
          if (rendered) chunks.push(rendered);
        }
      }
    }
  }

  let html = chunks.join('');
  if (!html) return '';

  // Do not wrap block-level textbox HTML in inline <span>/<strong> tags
  if (html.includes('class="doc-textbox"')) {
    return html;
  }

  const inlineStyles = [];
  if (colorRaw && SAFE_HEX_RE.test(colorRaw) && colorRaw.toLowerCase() !== '000000') {
    inlineStyles.push(`color:#${colorRaw}`);
  }
  if (szRaw && Number.isFinite(Number(szRaw))) {
    const pt = Number(szRaw) / 2;
    if (pt >= 7.5 && pt <= 28 && Math.abs(pt - 10.5) > 0.6) {
      inlineStyles.push(`font-size:${pt}pt`);
    }
  }
  if (fontFamily) {
    inlineStyles.push(`font-family:${fontFamily}`);
  }
  if (underline) inlineStyles.push('text-decoration:underline');
  if (strike) inlineStyles.push('text-decoration:line-through');

  if (bold) html = `<strong>${html}</strong>`;
  if (italic) html = `<em>${html}</em>`;
  if (vertAlign === 'superscript') html = `<sup>${html}</sup>`;
  else if (vertAlign === 'subscript') html = `<sub>${html}</sub>`;
  if (inlineStyles.length > 0) {
    html = `<span style="${inlineStyles.join(';')}">${html}</span>`;
  }
  return html;
}

async function renderDrawingElement(drawingEl, ctx) {
  // 1. Textbox content (<w:txbxContent>) — e.g. document control code box at top-right
  const txbxList = drawingEl.getElementsByTagName('w:txbxContent');
  if (txbxList && txbxList.length > 0) {
    const txbx = txbxList[0];
    const innerHtmlParts = [];
    for (const child of childElements(txbx)) {
      if (child.tagName === 'w:p') {
        const pHtml = await renderParagraph(child, ctx);
        if (pHtml) innerHtmlParts.push(pHtml);
      } else if (child.tagName === 'w:tbl') {
        const tHtml = await renderTable(child, ctx);
        if (tHtml) innerHtmlParts.push(tHtml);
      }
    }
    const content = innerHtmlParts.join('');
    if (!content.trim()) return '';
    // Check horizontal offset: large positive posOffset (> 5 inches = 4,572,000 EMU) aligns right
    const posH = drawingEl.getElementsByTagName('wp:positionH')[0];
    const posOffset = Number(posH?.getElementsByTagName('wp:posOffset')[0]?.textContent || 0);
    const alignClass = posOffset > 3500000 ? ' doc-textbox-right' : '';
    return `<div class="doc-textbox${alignClass}">${content}</div>`;
  }

  // 2. Embedded image (<a:blip>)
  const info = getBlipAndCropFromDrawing(drawingEl);
  if (!info) return '';
  const asset = await loadMediaAsset(zipRefFromCtx(ctx), ctx.relsMap, info.rId, ctx.mediaCache);
  return renderInlineImageHtml(asset, info);
}

function zipRefFromCtx(ctx) {
  return ctx.zip;
}

async function renderParagraph(pEl, ctx) {
  const pPr = firstChild(pEl, 'w:pPr');
  const pStyleId = pPr ? firstChild(pPr, 'w:pStyle')?.getAttribute('w:val') || null : null;
  const styleDef = pStyleId ? ctx.styles.get(pStyleId) : null;

  let jc = pPr ? firstChild(pPr, 'w:jc')?.getAttribute('w:val') || null : null;
  if (!jc && styleDef?.jc) jc = styleDef.jc;

  const pRPr = pPr ? firstChild(pPr, 'w:rPr') : null;
  const inheritedBold = (pRPr ? parseBoolProp(pRPr, 'w:b') : null) ?? styleDef?.bold ?? false;
  const inheritedItalic = (pRPr ? parseBoolProp(pRPr, 'w:i') : null) ?? styleDef?.italic ?? false;

  // Detect leading tab-indented signature blocks (e.g. Learning Contract lines starting with 10+ <w:tab/>)
  let leadingTabs = 0;
  let seenVisibleContent = false;
  const runChildren = [];
  for (let c = pEl.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    if (c.tagName === 'w:r' || c.tagName === 'w:hyperlink') {
      runChildren.push(c);
    }
  }

  for (const r of runChildren) {
    if (seenVisibleContent) break;
    if (r.tagName === 'w:hyperlink') {
      seenVisibleContent = true;
      break;
    }
    for (let k = r.firstChild; k; k = k.nextSibling) {
      if (k.nodeType !== 1) continue;
      if (k.tagName === 'w:tab') {
        leadingTabs += 1;
      } else if (k.tagName === 'w:t' && (k.textContent || '').trim() !== '') {
        seenVisibleContent = true;
        break;
      } else if (k.tagName === 'w:drawing' || k.tagName === 'mc:AlternateContent') {
        seenVisibleContent = true;
        break;
      }
    }
  }

  const isSignatureRightIndent = leadingTabs >= 6 && seenVisibleContent;

  // Render inline runs
  const innerParts = [];
  let skipTabsRemaining = isSignatureRightIndent ? leadingTabs : 0;
  for (const child of runChildren) {
    if (child.tagName === 'w:hyperlink') {
      const linkRuns = childElements(child, 'w:r');
      const linkParts = [];
      for (const lr of linkRuns) {
        linkParts.push(await renderRunContent(lr, { ...ctx, inheritedBold, inheritedItalic }));
      }
      const joined = linkParts.join('');
      if (joined) innerParts.push(`<span class="doc-link">${joined}</span>`);
      continue;
    }

    if (skipTabsRemaining > 0) {
      // Clone-free check: skip runs that ONLY contain leading <w:tab/> when converting to clean right-column indent
      const onlyTabs = childElements(child).every((el) => el.tagName === 'w:rPr' || el.tagName === 'w:tab');
      if (onlyTabs) {
        const tabCount = childElements(child, 'w:tab').length;
        if (tabCount > 0 && tabCount <= skipTabsRemaining) {
          skipTabsRemaining -= tabCount;
          continue;
        }
      }
    }

    const rHtml = await renderRunContent(child, { ...ctx, inheritedBold, inheritedItalic });
    if (rHtml) innerParts.push(rHtml);
  }

  let innerHtml = innerParts.join('');
  if (isSignatureRightIndent) {
    // Strip leading tabs and padding spaces inside right-aligned signature lines so labels center cleanly under lines
    innerHtml = innerHtml
      .replace(/<span class="doc-tab"><\/span>/g, '')
      .replace(/(<span[^>]*>(?:<strong>)?(?:<em>)?)(?:&nbsp;|\s)+/g, '$1')
      .replace(/^(?:&nbsp;|\s)+/, '');
  }

  // If this paragraph only held a textbox div, emit it directly without wrapping in <p>
  if (innerHtml.trim().startsWith('<div class="doc-textbox') && innerHtml.trim().endsWith('</div>')) {
    return innerHtml;
  }

  // Resolve list numbering (<w:numPr>)
  let listMarker = '';
  let listIndentPx = 0;
  const numPr = pPr ? firstChild(pPr, 'w:numPr') : null;
  if (numPr && innerHtml.trim()) {
    const ilvl = Number(firstChild(numPr, 'w:ilvl')?.getAttribute('w:val') || 0);
    const numId = firstChild(numPr, 'w:numId')?.getAttribute('w:val');
    if (numId && numId !== '0') {
      const absId = ctx.numbering.numToAbstract.get(numId);
      const lvlDef = absId ? ctx.numbering.abstractLevels.get(absId)?.get(ilvl) : null;
      const counterKey = `${numId}:${ilvl}`;
      const startVal = lvlDef?.start || 1;
      const nextCount = (ctx.listCounters.get(counterKey) ?? startVal - 1) + 1;
      ctx.listCounters.set(counterKey, nextCount);
      // Reset deeper sub-levels
      for (const k of [...ctx.listCounters.keys()]) {
        if (k.startsWith(`${numId}:`) && Number(k.split(':')[1]) > ilvl) {
          ctx.listCounters.delete(k);
        }
      }
      listMarker = `<span class="doc-list-marker">${escapeHtml(formatListMarker(lvlDef, nextCount))}</span>`;
      listIndentPx = Math.min(26 + ilvl * 18, 76);
    }
  }

  const classes = [];
  const styles = [];
  if (isSignatureRightIndent) {
    classes.push('doc-sig-line');
  } else if (jc === 'center') {
    styles.push('text-align:center');
  } else if (jc === 'right') {
    styles.push('text-align:right');
  } else if (jc === 'both' || jc === 'distribute') {
    styles.push('text-align:justify');
  }

  if (listIndentPx > 0) {
    styles.push(`padding-left:${listIndentPx}px`);
    classes.push('doc-list-item');
  } else if (!isSignatureRightIndent && pPr) {
    const ind = firstChild(pPr, 'w:ind');
    const leftTwips = Number(ind?.getAttribute('w:left') || 0);
    if (leftTwips >= 180) {
      styles.push(`margin-left:${Math.min(Math.round(leftTwips / 15), 140)}px`);
    }
  }

  // Detect heading tag from style name
  let tag = 'p';
  const styleName = (styleDef?.name || pStyleId || '').toLowerCase();
  if (/^heading\s*1$|^title$/.test(styleName)) tag = 'h1';
  else if (/^heading\s*2$|^subtitle$/.test(styleName)) tag = 'h2';
  else if (/^heading\s*3$/.test(styleName)) tag = 'h3';

  const isEmpty = !innerHtml.replace(/<span class="doc-tab"><\/span>/g, '').trim();
  if (isEmpty) {
    if (ctx.inTableCell) return '';
    return '<p class="doc-spacer">&nbsp;</p>';
  }

  const classAttr = classes.length > 0 ? ` class="${classes.join(' ')}"` : '';
  const styleAttr = styles.length > 0 ? ` style="${styles.join(';')}"` : '';
  return `<${tag}${classAttr}${styleAttr}>${listMarker}${innerHtml}</${tag}>`;
}

function getBorderStyle(tblPr) {
  const borders = tblPr ? firstChild(tblPr, 'w:tblBorders') : null;
  if (!borders) return 'bordered';
  const sides = ['w:top', 'w:left', 'w:bottom', 'w:right', 'w:insideH', 'w:insideV'];
  let visibleCount = 0;
  for (const side of sides) {
    const el = firstChild(borders, side);
    if (!el) continue;
    const val = (el.getAttribute('w:val') || '').toLowerCase();
    if (val && val !== 'none' && val !== 'nil') visibleCount += 1;
  }
  return visibleCount === 0 ? 'borderless' : 'bordered';
}

async function renderTable(tblEl, ctx) {
  const tblPr = firstChild(tblEl, 'w:tblPr');
  const borderMode = getBorderStyle(tblPr);

  // Extract column proportions from direct <w:tblGrid><w:gridCol w:w="..."/>
  const tblGrid = firstChild(tblEl, 'w:tblGrid');
  const gridCols = tblGrid
    ? childElements(tblGrid, 'w:gridCol')
        .map((c) => Number(c.getAttribute('w:w') || 0))
        .filter((w) => Number.isFinite(w) && w > 0)
    : [];
  const totalGridW = gridCols.reduce((sum, w) => sum + w, 0);

  const rowEls = childElements(tblEl, 'w:tr');
  if (rowEls.length === 0) return '';

  // Build logical row/cell matrix to resolve vertical merges (<w:vMerge>) into exact HTML rowspans
  const matrix = [];
  for (let r = 0; r < rowEls.length; r += 1) {
    const tcEls = childElements(rowEls[r], 'w:tc');
    const rowCells = [];
    let colCursor = 0;
    for (const tc of tcEls) {
      const tcPr = firstChild(tc, 'w:tcPr');
      const colspan = Math.max(1, Number(firstChild(tcPr, 'w:gridSpan')?.getAttribute('w:val') || 1));
      const vMergeEl = tcPr ? firstChild(tcPr, 'w:vMerge') : null;
      const vMergeVal = vMergeEl ? (vMergeEl.getAttribute('w:val') || 'continue').toLowerCase() : null;

      if (vMergeEl && vMergeVal !== 'restart') {
        // Vertical continuation: extend the cell directly above at this column
        for (let prevR = r - 1; prevR >= 0; prevR -= 1) {
          const above = matrix[prevR].find((cell) => cell.colStart === colCursor && !cell.skip);
          if (above) {
            above.rowspan += 1;
            break;
          }
        }
        rowCells.push({ skip: true, colStart: colCursor, colspan });
      } else {
        rowCells.push({
          skip: false,
          tc,
          tcPr,
          colStart: colCursor,
          colspan,
          rowspan: 1,
        });
      }
      colCursor += colspan;
    }
    matrix.push(rowCells);
  }

  let colgroupHtml = '';
  if (gridCols.length > 0 && totalGridW > 0) {
    const cols = gridCols
      .map((w) => `<col style="width:${((w / totalGridW) * 100).toFixed(2)}%;" />`)
      .join('');
    colgroupHtml = `<colgroup>${cols}</colgroup>`;
  }

  const rowsHtml = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const cellsHtml = [];
    let rowHasContent = false;
    for (const cell of matrix[r]) {
      if (cell.skip) continue;
      const cellParts = [];
      for (const child of childElements(cell.tc)) {
        if (child.tagName === 'w:p') {
          const pHtml = await renderParagraph(child, { ...ctx, inTableCell: true });
          if (pHtml) cellParts.push(pHtml);
        } else if (child.tagName === 'w:tbl') {
          const nestedHtml = await renderTable(child, { ...ctx, nestedTable: true });
          if (nestedHtml) cellParts.push(nestedHtml);
        }
      }

      let finalCellParts = cellParts;
      let cellWasPreparedBy = false;
      if (ctx.preparedBy && !ctx.nestedTable && !ctx.preparedByInjected) {
        const result = injectPreparedByIntoCellParts(
          cellParts,
          ctx.preparedBy,
          ctx.preparedByLabelRe || PREPARED_BY_LABEL_RE
        );
        if (result.injected) {
          ctx.preparedByInjected = true;
          cellWasPreparedBy = true;
          finalCellParts = result.parts;
        }
      }
      if (
        !cellWasPreparedBy &&
        !ctx.nestedTable &&
        (ctx.signedOfficialsByRole?.size > 0 || ctx.interactiveSignRole)
      ) {
        const officialRes = injectOfficialSignatoryIntoCellParts(
          finalCellParts,
          ctx.signedOfficialsByRole,
          ctx.injectedOfficialRoles,
          ctx.interactiveSignRole
        );
        if (officialRes.injected) {
          finalCellParts = officialRes.parts;
        }
      }

      const content = finalCellParts.join('');
      if (content.replace(/<[^>]+>|&nbsp;|\s/g, '').length > 0) {
        rowHasContent = true;
      }

      const cellStyles = [];
      const shd = cell.tcPr ? firstChild(cell.tcPr, 'w:shd') : null;
      const fill = shd?.getAttribute('w:fill');
      if (fill && SAFE_HEX_RE.test(fill) && fill.toLowerCase() !== 'ffffff') {
        cellStyles.push(`background-color:#${fill}`);
      }
      const vAlign = cell.tcPr ? firstChild(cell.tcPr, 'w:vAlign')?.getAttribute('w:val') : null;
      if (vAlign === 'center') cellStyles.push('vertical-align:middle');
      else if (vAlign === 'bottom') cellStyles.push('vertical-align:bottom');

      const attrs = [];
      if (cell.colspan > 1) attrs.push(`colspan="${cell.colspan}"`);
      if (cell.rowspan > 1) attrs.push(`rowspan="${cell.rowspan}"`);
      if (cellStyles.length > 0) attrs.push(`style="${cellStyles.join(';')}"`);
      const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
      cellsHtml.push(`<td${attrStr}>${content || '&nbsp;'}</td>`);
    }
    const rowClass = rowHasContent ? '' : ' class="doc-empty-row"';
    rowsHtml.push(`<tr${rowClass}>${cellsHtml.join('')}</tr>`);
  }

  const tblClass = `doc-table doc-table-${borderMode}${ctx.nestedTable ? ' doc-table-nested' : ''}`;
  const tableHtml = `<table class="${tblClass}">${colgroupHtml}<tbody>${rowsHtml.join('')}</tbody></table>`;
  return ctx.nestedTable ? tableHtml : `<div class="table-scroll">${tableHtml}</div>`;
}

/**
 * Renders a `.docx` binary buffer directly from OOXML (`word/document.xml`, headers,
 * footers, styles, numbering, embedded media, and page orientation) into a self-contained,
 * strictly sanitized HTML preview document.
 *
 * Returns `null` if the buffer cannot be parsed via OOXML so the caller can fall back to `mammoth`.
 */
async function renderDocxBufferToFaithfulHtml(buffer, fileName = 'document.docx', options = {}) {
  if (!JSZip || !DOMParser || !Buffer.isBuffer(buffer) || buffer.length < 4) {
    return null;
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return null;
  }

  const docEntry = zip.file('word/document.xml');
  if (!docEntry) return null;

  const docXml = await docEntry.async('string');
  const doc = parseXmlDoc(docXml);
  if (!doc) return null;

  const body = doc.getElementsByTagName('w:body')[0];
  if (!body) return null;

  const [relsMap, numbering, styles] = await Promise.all([
    loadRelsMap(zip, 'word/_rels/document.xml.rels'),
    parseNumberingMap(zip),
    parseStylesMap(zip),
  ]);

  // Detect page orientation & width from <w:sectPr><w:pgSz>
  const sectPrList = doc.getElementsByTagName('w:sectPr');
  const sectPr = sectPrList.length > 0 ? sectPrList[sectPrList.length - 1] : null;
  const pgSz = sectPr ? firstChild(sectPr, 'w:pgSz') : null;
  const pgW = Number(pgSz?.getAttribute('w:w') || 12240);
  const pgH = Number(pgSz?.getAttribute('w:h') || 15840);
  const orient = (pgSz?.getAttribute('w:orient') || '').toLowerCase();
  const isLandscape = orient === 'landscape' || pgW > pgH;
  const sheetMaxWidthPx = isLandscape
    ? Math.min(Math.max(Math.round(pgW / 15), 1060), 1260)
    : Math.min(Math.max(Math.round(pgW / 15), 820), 920);

  const preparedBy = sanitizePreparedBy(options?.preparedBy);
  const signedOfficialsByRole = sanitizeOfficialSignatories(options?.officialSignatories);
  const rawInteractiveRole = String(options?.interactiveSignRole || '').trim().toLowerCase();
  const interactiveSignRole =
    ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(rawInteractiveRole) &&
    !signedOfficialsByRole.has(rawInteractiveRole)
      ? rawInteractiveRole
      : null;
  const bodyText = body.textContent || '';
  const preparedByLabelRe = /prepared\s+by/i.test(bodyText)
    ? PREPARED_BY_LABEL_RE
    : ALT_FACULTY_SIGNATORY_LABEL_RE;
  const ctx = {
    zip,
    relsMap,
    numbering,
    styles,
    mediaCache: new Map(),
    listCounters: new Map(),
    inTableCell: false,
    nestedTable: false,
    skipDrawings: false,
    preparedBy,
    preparedByLabelRe,
    preparedByInjected: false,
    signedOfficialsByRole,
    interactiveSignRole,
    injectedOfficialRoles: new Set(),
  };

  // Resolve active default header & footer referenced by <w:sectPr>
  let headerHtml = '';
  let footerHtml = '';
  if (sectPr) {
    const headerRefs = childElements(sectPr, 'w:headerReference');
    const defaultHeaderRef =
      headerRefs.find((el) => (el.getAttribute('w:type') || 'default') === 'default') || headerRefs[0];
    if (defaultHeaderRef) {
      const rId = defaultHeaderRef.getAttribute('r:id');
      const target = relsMap.get(rId)?.target;
      if (target) {
        const hPath = resolveWordTargetPath(target);
        const hRels = `word/_rels/${path.basename(hPath)}.rels`;
        headerHtml = await renderHeaderOrFooter(zip, hPath, hRels, 'header', ctx);
      }
    }

    const footerRefs = childElements(sectPr, 'w:footerReference');
    const defaultFooterRef =
      footerRefs.find((el) => (el.getAttribute('w:type') || 'default') === 'default') || footerRefs[0];
    if (defaultFooterRef) {
      const rId = defaultFooterRef.getAttribute('r:id');
      const target = relsMap.get(rId)?.target;
      if (target) {
        const fPath = resolveWordTargetPath(target);
        const fRels = `word/_rels/${path.basename(fPath)}.rels`;
        footerHtml = await renderHeaderOrFooter(zip, fPath, fRels, 'footer', ctx);
      }
    }
  }

  // Render body paragraphs & tables in document order
  const bodyParts = [];
  let consecutiveSpacers = 0;
  for (const child of childElements(body)) {
    if (child.tagName === 'w:p') {
      const pHtml = await renderParagraph(child, ctx);
      if (pHtml === '<p class="doc-spacer">&nbsp;</p>') {
        consecutiveSpacers += 1;
        // Collapse runs of 3+ empty paragraphs (Google Docs page-break spacers) into a clean gap
        if (consecutiveSpacers <= 1 && bodyParts.length > 0) {
          bodyParts.push(pHtml);
        }
      } else if (pHtml) {
        consecutiveSpacers = 0;
        bodyParts.push(pHtml);
      }
    } else if (child.tagName === 'w:tbl') {
      consecutiveSpacers = 0;
      const tHtml = await renderTable(child, ctx);
      if (tHtml) bodyParts.push(tHtml);
    }
  }

  let finalBodyParts = bodyParts;
  if (preparedBy && !ctx.preparedByInjected) {
    const bodyInjectResult = injectPreparedByIntoParts(finalBodyParts, preparedBy, {
      labelRe: ctx.preparedByLabelRe,
      stopAtTables: true,
    });
    if (bodyInjectResult.injected) {
      ctx.preparedByInjected = true;
      finalBodyParts = bodyInjectResult.parts;
    }
  }

  if (ctx.signedOfficialsByRole?.size > 0 || ctx.interactiveSignRole) {
    finalBodyParts = injectOfficialSignatoriesIntoBodyParts(
      finalBodyParts,
      ctx.signedOfficialsByRole,
      ctx.injectedOfficialRoles,
      ctx.interactiveSignRole
    );
  }

  if (preparedBy && !ctx.preparedByInjected) {
    const fallbackSig = buildPreparedBySignatoryHtml(preparedBy, { includeName: true });
    if (fallbackSig) {
      finalBodyParts.push(
        `<section class="doc-prepared-fallback">` +
          `<p class="doc-prepared-fallback-label">Prepared by:</p>` +
          fallbackSig +
          `<p class="doc-prepared-fallback-role">Faculty</p>` +
          `</section>`
      );
    }
  }

  // Any signed CESS official (Sec / Dept Chair / Dean) whose slot wasn't present in the Word layout
  // gets rendered cleanly in a compact official e-signature bar at the bottom of the document.
  const remainingOfficials = ALLOWED_OFFICIAL_SIGNATORY_ROLES.filter(
    (role) => ctx.signedOfficialsByRole.has(role) && !ctx.injectedOfficialRoles.has(role)
  ).map((role) => ctx.signedOfficialsByRole.get(role));

  if (remainingOfficials.length > 0) {
    const cardsHtml = remainingOfficials
      .map((official) => {
        const heading =
          official.role === 'dean'
            ? 'Approved by:'
            : official.role === 'chairperson'
            ? 'Reviewed / Endorsed by:'
            : 'Verified by:';
        const sigHtml = buildPreparedBySignatoryHtml(official, { includeName: true });
        const dateStr = formatSignatoryDate(official.signedAt);
        const dateHtml = dateStr
          ? `<p class="doc-official-date">Date Signed: <span class="doc-official-date-val">${escapeHtml(dateStr)}</span></p>`
          : '';
        return (
          `<div class="doc-official-fallback-card">` +
          `<p class="doc-prepared-fallback-label">${heading}</p>` +
          sigHtml +
          `<p class="doc-prepared-fallback-role">${escapeHtml(official.officeLabel)}</p>` +
          dateHtml +
          `</div>`
        );
      })
      .join('');
    finalBodyParts.push(`<section class="doc-official-fallback-grid">${cardsHtml}</section>`);
  }

  const bodyHtml = finalBodyParts.join('\n').trim();
  if (!bodyHtml) return null;

  const safeTitle = escapeHtml(fileName || 'document.docx');
  const orientationBadge = isLandscape ? 'DOCX Preview • Landscape' : 'DOCX Preview';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle} — Preview</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px 12px 36px;
      background: #f3f1fa;
      color: #111827;
      font-family: 'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, 'Segoe UI', Arial, sans-serif;
      font-size: 13.5px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    .sheet {
      max-width: ${sheetMaxWidthPx}px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #d8d4e8;
      border-radius: 10px;
      box-shadow: 0 8px 28px rgba(30, 16, 53, 0.10);
      overflow: hidden;
    }
    .sheet-header {
      background: #4c2882;
      color: #ffffff;
      padding: 10px 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      font-size: 12.5px;
      font-weight: 600;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .sheet-badge {
      background: rgba(255, 255, 255, 0.18);
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      white-space: nowrap;
    }
    .doc-chrome {
      position: relative;
      width: 100%;
      overflow: hidden;
      background: #ffffff;
    }
    .doc-chrome-plain {
      width: 100%;
      padding: 8px 24px 0;
      text-align: center;
    }
    .doc-chrome-plain img {
      max-width: 100%;
      height: auto;
    }
    .doc-chrome-header {
      border-bottom: 1px solid #eef0f4;
    }
    .doc-chrome-footer {
      border-top: 1px solid #eef0f4;
      margin-top: 12px;
    }
    .doc-chrome-text {
      padding: 4px 36px;
      font-size: 11px;
      color: #4b5563;
    }
    .sheet-body {
      padding: 18px 32px 28px;
      overflow-wrap: break-word;
      word-break: normal;
    }
    @media (max-width: 640px) {
      body { padding: 8px 6px 24px; font-size: 12.5px; }
      .sheet-body { padding: 14px 12px 20px; }
    }
    .sheet-body h1 { font-size: 1.35rem; margin: 0 0 0.6rem; color: #1e1035; font-weight: 700; }
    .sheet-body h2 { font-size: 1.12rem; margin: 0.9rem 0 0.45rem; color: #2e1065; font-weight: 700; }
    .sheet-body h3 { font-size: 1rem; margin: 0.75rem 0 0.35rem; color: #3b0764; font-weight: 700; }
    .sheet-body p { margin: 0 0 0.38rem; }
    .sheet-body p.doc-spacer { margin: 0; height: 0.55rem; line-height: 0.55rem; font-size: 1px; }
    .doc-textbox {
      margin: 0 0 0.5rem;
      font-size: 11.5px;
      color: #1f2937;
    }
    .doc-textbox-right {
      text-align: right;
    }
    .doc-textbox p {
      margin: 0;
    }
    .doc-tab {
      display: inline-block;
      width: 2.2em;
    }
    .doc-list-item {
      text-indent: -1.15em;
      margin-bottom: 0.3rem;
    }
    .doc-list-marker {
      display: inline-block;
      min-width: 1.15em;
      font-weight: 600;
    }
    .sheet-body p.doc-sig-line {
      margin: 0 0 0.25rem auto;
      width: min(360px, 92%);
      text-align: center;
    }
    .sheet-body p.doc-sig-line .doc-tab {
      display: none;
    }
    .doc-link {
      color: #4c2882;
      text-decoration: underline;
    }
    .doc-inline-img {
      max-width: 100%;
      height: auto;
      display: inline-block;
      vertical-align: middle;
    }
    .table-scroll {
      width: 100%;
      overflow-x: auto;
      margin: 0.65rem 0 0.85rem;
      -webkit-overflow-scrolling: touch;
    }
    .doc-table {
      width: 100%;
      ${isLandscape ? 'min-width: 720px;' : ''}
      border-collapse: collapse;
      table-layout: auto;
      font-size: 12.5px;
      line-height: 1.4;
      color: #111827;
    }
    .doc-table-nested {
      min-width: 0;
      margin: 0.55rem 0;
      font-size: 11.8px;
    }
    .doc-table-bordered > tbody > tr > td {
      border: 1px solid #334155;
      padding: 6px 8px;
      vertical-align: top;
      text-align: left;
    }
    .doc-table-borderless > tbody > tr > td {
      border: none;
      padding: 4px 6px;
      vertical-align: top;
      text-align: left;
    }
    .doc-table td > p:last-child {
      margin-bottom: 0;
    }
    .doc-table tr.doc-empty-row > td {
      height: 28px;
    }
    .doc-prepared-signatory {
      margin: 4px 0 4px;
    }
    .doc-prepared-sig-wrap {
      min-height: 44px;
      display: flex;
      align-items: flex-end;
      justify-content: flex-start;
      margin-bottom: -4px;
    }
    .doc-prepared-sig-img {
      max-height: 52px;
      max-width: 195px;
      width: auto;
      height: auto;
      object-fit: contain;
      object-position: left bottom;
      mix-blend-mode: multiply;
      display: block;
    }
    .sheet-body p.doc-prepared-name {
      margin: 2px 0 2px;
      font-weight: 700;
      text-transform: uppercase;
      text-decoration: underline;
      text-underline-offset: 2px;
      letter-spacing: 0.015em;
      color: #111827;
    }
    .doc-prepared-fallback {
      margin-top: 18px;
      padding: 12px 14px;
      border: 1px solid #334155;
      max-width: 320px;
      background: #ffffff;
    }
    .sheet-body p.doc-prepared-fallback-label {
      margin: 0 0 4px;
      font-size: 12px;
    }
    .sheet-body p.doc-prepared-fallback-role {
      margin: 2px 0 0;
      font-size: 12px;
    }
    .sheet-body p.doc-official-date {
      margin: 3px 0 0;
      font-size: 11.5px;
      color: #1f2937;
    }
    .doc-official-date-val {
      border-bottom: 1px solid #334155;
      padding: 0 4px 1px;
      font-weight: 600;
    }
    .doc-official-fallback-grid {
      margin-top: 18px;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
    }
    .doc-official-fallback-card {
      padding: 12px 14px;
      border: 1px solid #334155;
      background: #ffffff;
    }
    .doc-sign-here-wrap {
      margin: 6px 0;
    }
    .doc-sign-here-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1.5px dashed #4c2882;
      background: #f5f3ff;
      color: #4c2882;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .doc-sign-here-btn:hover {
      background: #ede9fe;
    }
  </style>
</head>
<body>
  <article class="sheet">
    <header class="sheet-header">
      <span>${safeTitle}</span>
      <span class="sheet-badge">${orientationBadge}</span>
    </header>
    ${headerHtml}
    <main class="sheet-body">${bodyHtml}</main>
    ${footerHtml}
  </article>
  ${
    ctx.interactiveSignRole
      ? `<script>document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-sign-role]');if(b&&window.parent){window.parent.postMessage({type:'docuflow:sign-slot',role:b.getAttribute('data-sign-role')},'*');}});</script>`
      : ''
  }
</body>
</html>`;
}

module.exports = {
  renderDocxBufferToFaithfulHtml,
};
