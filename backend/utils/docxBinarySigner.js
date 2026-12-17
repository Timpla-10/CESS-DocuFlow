const JSZip = require('jszip');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const {
  ALLOWED_OFFICIAL_SIGNATORY_ROLES,
  BLANK_LINE_PLACEHOLDER_RE,
  DATE_SIGNED_LINE_RE,
  sanitizeSignatureDataUrl,
  isOfficialHeadingLine,
  isOfficialRoleLine,
  classifyOfficialRoleFromLines,
  formatSignatoryDate,
} = require('./officialSignatoryRules');

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const IMAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

const PREPARED_BY_RE = /^prepared\s+by\s*:?/i;
const ALT_FACULTY_RE = /^(?:submitted|requested)\s+by\s*:?/i;
const OTHER_SIGNATORY_RE =
  /^(?:reviewed|approved|noted|endorsed|checked|verified|concurred|recommending\s+approval)\s*(?:by)?\s*:?/i;
const FACULTY_ROLE_OR_DATE_RE =
  /^(?:faculty|instructor|professor|teacher|requester|proponent|date(?:\s+signed)?\s*:)/i;

const EMU_PER_INCH = 914400;
const MAX_SIG_WIDTH_EMU = Math.round(1.85 * EMU_PER_INCH); // ~1.85 in
const MAX_SIG_HEIGHT_EMU = Math.round(0.54 * EMU_PER_INCH); // ~0.54 in

function decodeDataImage(dataUrl) {
  const safe = sanitizeSignatureDataUrl(dataUrl);
  if (!safe) return null;
  const match = safe.match(/^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const rawSubtype = match[1].toLowerCase();
  const ext = rawSubtype === 'jpeg' ? 'jpg' : rawSubtype;
  const contentType =
    ext === 'jpg'
      ? 'image/jpeg'
      : ext === 'png'
      ? 'image/png'
      : ext === 'webp'
      ? 'image/webp'
      : 'image/gif';
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) return null;
  return { ext, contentType, buffer };
}

function getImageDimensions(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { width: 320, height: 100 };
  if (
    ext === 'png' ||
    (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }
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
  return { width: 320, height: 100 };
}

function computeSignatureEmu(pixelW, pixelH) {
  const aspect = pixelW > 0 && pixelH > 0 ? pixelW / pixelH : 3.2;
  let cx = MAX_SIG_WIDTH_EMU;
  let cy = Math.round(cx / aspect);
  if (cy > MAX_SIG_HEIGHT_EMU) {
    cy = MAX_SIG_HEIGHT_EMU;
    cx = Math.round(cy * aspect);
  }
  cx = Math.max(Math.round(0.45 * EMU_PER_INCH), Math.min(cx, MAX_SIG_WIDTH_EMU));
  cy = Math.max(Math.round(0.28 * EMU_PER_INCH), Math.min(cy, MAX_SIG_HEIGHT_EMU));
  return { cx, cy };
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

function extractParagraphText(pEl) {
  if (!pEl) return '';
  const tNodes = pEl.getElementsByTagName('w:t');
  let out = '';
  for (let i = 0; i < tNodes.length; i += 1) {
    out += tNodes[i].textContent || '';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function escapeXmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function createDrawingParagraph(xmlDoc, { rId, docPrId, name, cx, cy }) {
  const safeDesc = escapeXmlAttr(`Signature of ${name || 'Signatory'}`);
  const safeName = escapeXmlAttr(`DocuFlowSig_${docPrId}`);
  const snippet =
    `<w:p xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<w:pPr><w:spacing w:before="40" w:after="20"/></w:pPr>` +
    `<w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}" descr="${safeDesc}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="${PIC_NS}">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}" descr="${safeDesc}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${escapeXmlAttr(rId)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData></a:graphic>` +
    `</wp:inline>` +
    `</w:drawing></w:r></w:p>`;
  const parser = new DOMParser({
    errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} },
  });
  const fragDoc = parser.parseFromString(snippet, 'application/xml');
  return xmlDoc.importNode(fragDoc.documentElement, true);
}

function createPrintedNameParagraph(xmlDoc, name) {
  const safeText = escapeXmlAttr(String(name || '').trim().toUpperCase());
  const snippet =
    `<w:p xmlns:w="${W_NS}">` +
    `<w:pPr><w:spacing w:before="20" w:after="40"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:u w:val="single"/><w:sz w:val="20"/></w:rPr>` +
    `<w:t xml:space="preserve">${safeText}</w:t></w:r></w:p>`;
  const parser = new DOMParser({
    errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} },
  });
  const fragDoc = parser.parseFromString(snippet, 'application/xml');
  return xmlDoc.importNode(fragDoc.documentElement, true);
}

function createDateSignedParagraph(xmlDoc, prefix, formattedDate) {
  const safePrefix = escapeXmlAttr(prefix || 'Date Signed:');
  const safeDate = escapeXmlAttr(formattedDate);
  const snippet =
    `<w:p xmlns:w="${W_NS}">` +
    `<w:pPr><w:spacing w:before="20" w:after="40"/></w:pPr>` +
    `<w:r><w:t xml:space="preserve">${safePrefix} </w:t></w:r>` +
    `<w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr>` +
    `<w:t xml:space="preserve">${safeDate}</w:t></w:r></w:p>`;
  const parser = new DOMParser({
    errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} },
  });
  const fragDoc = parser.parseFromString(snippet, 'application/xml');
  return xmlDoc.importNode(fragDoc.documentElement, true);
}

function ensureContentType(ctDoc, ext, contentType) {
  const typesEl = ctDoc.documentElement;
  if (!typesEl) return;
  const defaults = typesEl.getElementsByTagName('Default');
  for (let i = 0; i < defaults.length; i += 1) {
    if (String(defaults[i].getAttribute('Extension') || '').toLowerCase() === ext.toLowerCase()) {
      return;
    }
  }
  const el = ctDoc.createElementNS(CT_NS, 'Default');
  el.setAttribute('Extension', ext);
  el.setAttribute('ContentType', contentType);
  typesEl.appendChild(el);
}

function nextRelationshipId(relsDoc) {
  const rels = relsDoc.getElementsByTagName('Relationship');
  let maxNum = 100;
  for (let i = 0; i < rels.length; i += 1) {
    const id = rels[i].getAttribute('Id') || '';
    const m = id.match(/^rId(\d+)$/i);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `rId${maxNum + 1}`;
}

function nextDocPrId(xmlDoc) {
  const docPrs = xmlDoc.getElementsByTagName('wp:docPr');
  let maxId = 9000;
  for (let i = 0; i < docPrs.length; i += 1) {
    const id = Number(docPrs[i].getAttribute('id') || 0);
    if (Number.isFinite(id)) maxId = Math.max(maxId, id);
  }
  return maxId + 1;
}

function insertNodesAtSlot(parentEl, { placeholderP, existingNameP, afterP, beforeP }, nodes) {
  if (!parentEl || !nodes.length) return false;
  if (placeholderP && placeholderP.parentNode === parentEl) {
    for (const n of nodes) parentEl.insertBefore(n, placeholderP);
    parentEl.removeChild(placeholderP);
    return true;
  }
  if (existingNameP && existingNameP.parentNode === parentEl) {
    for (const n of nodes) parentEl.insertBefore(n, existingNameP);
    return true;
  }
  if (afterP && afterP.parentNode === parentEl) {
    const ref = afterP.nextSibling;
    for (const n of nodes) parentEl.insertBefore(n, ref);
    return true;
  }
  if (beforeP && beforeP.parentNode === parentEl) {
    for (const n of nodes) parentEl.insertBefore(n, beforeP);
    return true;
  }
  for (const n of nodes) parentEl.appendChild(n);
  return true;
}

function fillDateSignedInParagraphs(xmlDoc, paragraphs, formattedDate) {
  if (!formattedDate) return;
  for (const p of paragraphs) {
    const plain = extractParagraphText(p);
    if (
      DATE_SIGNED_LINE_RE.test(plain) &&
      /date(?:\s+signed)?\s*:\s*[_\-\u2013\u2014.\s]*$/i.test(plain) &&
      p.parentNode
    ) {
      const prefix = plain.match(/^(date(?:\s+signed)?\s*:)/i)?.[1] || 'Date Signed:';
      const newDateP = createDateSignedParagraph(xmlDoc, prefix, formattedDate);
      p.parentNode.replaceChild(newDateP, p);
    }
  }
}

/**
 * Permanently embeds Faculty ("Prepared by:") and signed CESS Official
 * (College Secretary, Department Chairperson, College Dean ONLY) e-signatures,
 * printed names, and dates directly into a `.docx` binary Buffer as native OOXML.
 */
async function embedSignatoriesIntoDocxBuffer(
  buffer,
  { preparedBy = null, officialSignatories = null } = {}
) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return buffer;

  // Normalize preparedBy
  const safePreparedBy =
    preparedBy && typeof preparedBy === 'object'
      ? {
          name: String(preparedBy.name || '').trim().slice(0, 160),
          signatureUrl: sanitizeSignatureDataUrl(preparedBy.signatureUrl || preparedBy.image),
        }
      : null;
  const hasPreparedBy = Boolean(safePreparedBy && (safePreparedBy.name || safePreparedBy.signatureUrl));

  // Normalize officialSignatories strictly capped at secretary | chairperson | dean
  const signedOfficials = new Map();
  if (Array.isArray(officialSignatories)) {
    for (const item of officialSignatories) {
      if (!item || typeof item !== 'object') continue;
      const role = String(item.role || '').trim().toLowerCase();
      if (!ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(role)) continue;
      if (item.status && item.status !== 'signed') continue;
      const name = String(item.signerName || item.name || '').trim().slice(0, 160);
      const signatureUrl = sanitizeSignatureDataUrl(item.signatureUrl || item.image);
      if (!name && !signatureUrl) continue;
      signedOfficials.set(role, {
        role,
        name,
        signatureUrl,
        signedAt: item.signedAt || item.signed_at || null,
      });
    }
  }

  if (!hasPreparedBy && signedOfficials.size === 0) return buffer;

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return buffer;
  }

  const docEntry = zip.file('word/document.xml');
  if (!docEntry) return buffer;

  const parser = new DOMParser({
    errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} },
  });
  const xmlDoc = parser.parseFromString(await docEntry.async('string'), 'application/xml');
  const body = xmlDoc?.getElementsByTagName('w:body')?.[0];
  if (!body) return buffer;

  // Load or initialize word/_rels/document.xml.rels
  const relsPath = 'word/_rels/document.xml.rels';
  const existingRelsXml = zip.file(relsPath)
    ? await zip.file(relsPath).async('string')
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const relsDoc = parser.parseFromString(existingRelsXml, 'application/xml');

  // Load [Content_Types].xml
  const ctPath = '[Content_Types].xml';
  const existingCtXml = zip.file(ctPath) ? await zip.file(ctPath).async('string') : null;
  const ctDoc = existingCtXml ? parser.parseFromString(existingCtXml, 'application/xml') : null;

  let nextPrId = nextDocPrId(xmlDoc);
  let modified = false;

  const registerSignatureImage = (roleKey, dataUrl, displayName) => {
    const decoded = decodeDataImage(dataUrl);
    if (!decoded) return null;
    const { width, height } = getImageDimensions(decoded.buffer, decoded.ext);
    const { cx, cy } = computeSignatureEmu(width, height);
    const mediaFileName = `docuflow_sig_${roleKey}_${nextPrId}.${decoded.ext}`;
    zip.file(`word/media/${mediaFileName}`, decoded.buffer);

    const rId = nextRelationshipId(relsDoc);
    const relEl = relsDoc.createElementNS(RELS_NS, 'Relationship');
    relEl.setAttribute('Id', rId);
    relEl.setAttribute('Type', IMAGE_REL_TYPE);
    relEl.setAttribute('Target', `media/${mediaFileName}`);
    relsDoc.documentElement.appendChild(relEl);

    if (ctDoc) {
      ensureContentType(ctDoc, decoded.ext, decoded.contentType);
    }

    const docPrId = nextPrId;
    nextPrId += 1;
    return createDrawingParagraph(xmlDoc, { rId, docPrId, name: displayName, cx, cy });
  };

  let preparedByInjected = false;
  const injectedOfficialRoles = new Set();

  const bodyText = body.textContent || '';
  const facultyLabelRe = /prepared\s+by/i.test(bodyText) ? PREPARED_BY_RE : ALT_FACULTY_RE;

  const applyFacultyToParagraphs = (parentEl, paragraphs) => {
    if (!hasPreparedBy || preparedByInjected) return false;
    const texts = paragraphs.map(extractParagraphText);
    const labelIdx = texts.findIndex((t) => facultyLabelRe.test(t));
    if (labelIdx === -1) return false;

    let placeholderP = null;
    let existingNameP = null;
    for (let i = labelIdx + 1; i < paragraphs.length; i += 1) {
      const txt = texts[i];
      if (!txt) continue;
      if (OTHER_SIGNATORY_RE.test(txt) || FACULTY_ROLE_OR_DATE_RE.test(txt)) break;
      if (BLANK_LINE_PLACEHOLDER_RE.test(txt)) {
        placeholderP = paragraphs[i];
        break;
      }
      existingNameP = paragraphs[i];
      break;
    }

    const nodes = [];
    if (safePreparedBy.signatureUrl) {
      const imgP = registerSignatureImage('faculty', safePreparedBy.signatureUrl, safePreparedBy.name);
      if (imgP) nodes.push(imgP);
    }
    if (safePreparedBy.name && !existingNameP) {
      nodes.push(createPrintedNameParagraph(xmlDoc, safePreparedBy.name));
    }
    if (!nodes.length) return false;

    const ok = insertNodesAtSlot(
      parentEl,
      { placeholderP, existingNameP, afterP: paragraphs[labelIdx] },
      nodes
    );
    if (ok) {
      preparedByInjected = true;
      modified = true;
    }
    return ok;
  };

  const applyOfficialToParagraphs = (parentEl, paragraphs, targetRole = null) => {
    const texts = paragraphs.map(extractParagraphText);
    const role = targetRole || classifyOfficialRoleFromLines(texts);
    if (!role || injectedOfficialRoles.has(role) || !signedOfficials.has(role)) return false;

    const official = signedOfficials.get(role);
    const headingIdx = texts.findIndex((t) => isOfficialHeadingLine(t));
    const searchStart = headingIdx !== -1 ? headingIdx + 1 : 0;

    let placeholderP = null;
    let existingNameP = null;
    let roleLineP = null;
    for (let i = searchStart; i < paragraphs.length; i += 1) {
      const txt = texts[i];
      if (!txt) continue;
      if (isOfficialRoleLine(txt)) {
        if (!roleLineP) roleLineP = paragraphs[i];
        continue;
      }
      if (BLANK_LINE_PLACEHOLDER_RE.test(txt)) {
        placeholderP = paragraphs[i];
        break;
      }
      existingNameP = paragraphs[i];
      break;
    }

    const nodes = [];
    if (official.signatureUrl) {
      const imgP = registerSignatureImage(role, official.signatureUrl, official.name);
      if (imgP) nodes.push(imgP);
    }
    if (official.name && !existingNameP) {
      nodes.push(createPrintedNameParagraph(xmlDoc, official.name));
    }
    if (!nodes.length) return false;

    const ok = insertNodesAtSlot(
      parentEl,
      {
        placeholderP,
        existingNameP,
        afterP: headingIdx !== -1 ? paragraphs[headingIdx] : null,
        beforeP: roleLineP,
      },
      nodes
    );
    if (ok) {
      fillDateSignedInParagraphs(xmlDoc, paragraphs, formatSignatoryDate(official.signedAt));
      injectedOfficialRoles.add(role);
      modified = true;
    }
    return ok;
  };

  // Pass 1: Table cells (<w:tc>)
  const cells = body.getElementsByTagName('w:tc');
  for (let i = 0; i < cells.length; i += 1) {
    const tc = cells[i];
    const pEls = childElements(tc, 'w:p');
    if (pEls.length === 0) continue;

    if (hasPreparedBy && !preparedByInjected && applyFacultyToParagraphs(tc, pEls)) {
      continue;
    }
    if (signedOfficials.size > injectedOfficialRoles.size) {
      applyOfficialToParagraphs(tc, pEls);
    }
  }

  // Pass 2: Top-level body paragraphs (<w:p> direct children of <w:body>)
  const topParagraphs = childElements(body, 'w:p');
  if (hasPreparedBy && !preparedByInjected && topParagraphs.length > 0) {
    applyFacultyToParagraphs(body, topParagraphs);
  }
  if (signedOfficials.size > injectedOfficialRoles.size && topParagraphs.length > 0) {
    for (const role of signedOfficials.keys()) {
      if (injectedOfficialRoles.has(role)) continue;
      const currentTopPs = childElements(body, 'w:p');
      const texts = currentTopPs.map(extractParagraphText);
      for (let i = 0; i < currentTopPs.length; i += 1) {
        const txt = texts[i];
        if (!txt || (!isOfficialHeadingLine(txt) && !isOfficialRoleLine(txt))) continue;
        const group = [currentTopPs[i]];
        if (isOfficialHeadingLine(txt)) {
          for (let j = i + 1; j < Math.min(currentTopPs.length, i + 5); j += 1) {
            const nxt = texts[j];
            if (!nxt) continue;
            if (isOfficialHeadingLine(nxt) || PREPARED_BY_RE.test(nxt) || ALT_FACULTY_RE.test(nxt)) break;
            group.push(currentTopPs[j]);
          }
        } else {
          for (let j = i - 1; j >= Math.max(0, i - 2); j -= 1) {
            const prev = texts[j];
            if (!prev) continue;
            if (PREPARED_BY_RE.test(prev) || ALT_FACULTY_RE.test(prev)) break;
            group.unshift(currentTopPs[j]);
            if (isOfficialHeadingLine(prev)) break;
          }
        }
        if (classifyOfficialRoleFromLines(group.map(extractParagraphText)) === role) {
          if (applyOfficialToParagraphs(body, group, role)) break;
        }
      }
    }
  }

  if (!modified) return buffer;

  const serializer = new XMLSerializer();
  zip.file('word/document.xml', serializer.serializeToString(xmlDoc));
  zip.file(relsPath, serializer.serializeToString(relsDoc));
  if (ctDoc) {
    zip.file(ctPath, serializer.serializeToString(ctDoc));
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = {
  embedSignatoriesIntoDocxBuffer,
};
