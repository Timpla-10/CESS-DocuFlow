const crypto = require('crypto');
const supabase = require('../config/database');
const FileStorageService = require('../services/fileStorageService');
const { ROLE_OFFICE, ROLE_TO_OFFICE_NAME } = require('../utils/roles');

const TABLE = 'document_signature';

// Runtime fallback store used when `document_signature` table is not yet migrated
const fallbackSignaturesByDoc = new Map(); // docId -> raw rows[]

function isMissingTableError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg)
  );
}

function sanitizePlacement(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const xPct = Number(raw.xPct);
  const yPct = Number(raw.yPct);
  if (!Number.isFinite(xPct) || !Number.isFinite(yPct)) return null;
  const widthPct = Number.isFinite(Number(raw.widthPct))
    ? Math.min(60, Math.max(10, Number(raw.widthPct)))
    : 24;
  const page = Number.isFinite(Number(raw.page)) ? Math.max(1, Math.floor(Number(raw.page))) : 1;
  const attachmentId = raw.attachmentId ? String(raw.attachmentId).trim().slice(0, 120) : null;
  return {
    attachmentId,
    page,
    xPct: Math.round(Math.min(95, Math.max(0, xPct)) * 100) / 100,
    yPct: Math.round(Math.min(95, Math.max(0, yPct)) * 100) / 100,
    widthPct: Math.round(widthPct * 100) / 100,
  };
}

function encodePlacementIntoUrl(baseUrl, placement) {
  const safe = sanitizePlacement(placement);
  if (!safe) return baseUrl;
  const params = new URLSearchParams();
  params.set('pg', String(safe.page));
  params.set('x', String(safe.xPct));
  params.set('y', String(safe.yPct));
  params.set('w', String(safe.widthPct));
  if (safe.attachmentId) params.set('a', safe.attachmentId);
  return `${baseUrl}?${params.toString()}`;
}

function decodePlacementFromUrl(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  const qIdx = urlStr.indexOf('?');
  if (qIdx === -1) return null;
  try {
    const params = new URLSearchParams(urlStr.slice(qIdx + 1));
    if (!params.has('x') || !params.has('y')) return null;
    return sanitizePlacement({
      attachmentId: params.get('a') || null,
      page: params.get('pg') || 1,
      xPct: params.get('x'),
      yPct: params.get('y'),
      widthPct: params.get('w') || 24,
    });
  } catch {
    return null;
  }
}

function normalizeSignature(row) {
  if (!row) return null;
  const id = row.signature_id || row.id;
  const docId = row.document_id;
  const officeName = row.office_name || 'College Secretary';
  const officeId = ROLE_OFFICE[row.signer_role] || String(row.signer_role || 'secretary').toLowerCase();
  const previewUrl = `/api/documents/${docId}/signatures/${id}/preview`;
  const placement = sanitizePlacement(row.placement) || decodePlacementFromUrl(row.signature_url);

  return {
    id,
    signature_id: id,
    documentId: docId,
    document_id: docId,
    signerId: row.signer_id || null,
    signer_id: row.signer_id || null,
    signerName: row.signer_name || 'Authorized Signatory',
    signer_name: row.signer_name || 'Authorized Signatory',
    signerRole: row.signer_role || 'secretary',
    signer_role: row.signer_role || 'secretary',
    office: officeId,
    officeName,
    office_name: officeName,
    actionType: row.action_type || 'Signed',
    action_type: row.action_type || 'Signed',
    revision: Number(row.revision_no) || 1,
    revision_no: Number(row.revision_no) || 1,
    signedAt: row.signed_at,
    signed_at: row.signed_at,
    image: row.signature_data || row.signature_url || previewUrl,
    signatureUrl: row.signature_url || previewUrl,
    previewUrl,
    storagePath: row.storage_path || null,
    mimeType: row.mime_type || 'image/png',
    signatureHash: row.signature_hash || null,
    signature_hash: row.signature_hash || null,
    placement: placement || null,
  };
}

const SignatureModel = {
  TABLE,

  _resetFallbackStore() {
    fallbackSignaturesByDoc.clear();
  },

  async listByDocument(documentId) {
    if (!documentId) return [];
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('document_id', documentId)
      .order('signed_at', { ascending: true });

    if (error) {
      if (isMissingTableError(error)) {
        return (fallbackSignaturesByDoc.get(String(documentId)) || []).map(normalizeSignature);
      }
      throw error;
    }

    const dbRows = Array.isArray(data) ? data : [];
    const fallbackRows = fallbackSignaturesByDoc.get(String(documentId)) || [];
    const seen = new Set(dbRows.map((r) => r.signature_id));
    const merged = [...dbRows, ...fallbackRows.filter((r) => !seen.has(r.signature_id))];
    merged.sort((a, b) => new Date(a.signed_at || 0).getTime() - new Date(b.signed_at || 0).getTime());
    return merged.map(normalizeSignature);
  },

  async getById(documentId, signatureId) {
    if (!documentId || !signatureId) return null;
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('document_id', documentId)
      .eq('signature_id', signatureId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        const list = fallbackSignaturesByDoc.get(String(documentId)) || [];
        return normalizeSignature(list.find((r) => String(r.signature_id) === String(signatureId)) || null);
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] || null : data;
    if (row) return normalizeSignature(row);
    const list = fallbackSignaturesByDoc.get(String(documentId)) || [];
    return normalizeSignature(list.find((r) => String(r.signature_id) === String(signatureId)) || null);
  },

  /**
   * Validates, stores, and records an official e-signature image for a document.
   * Accepts a multipart uploaded image file OR base64/dataUrl payload OR verified storage path.
   */
  async createSignature({
    documentId,
    signer,
    actionType = 'Signed',
    revisionNo = 1,
    signatureInput = null,
    uploadedFile = null,
    placement = null,
  }) {
    const incoming = FileStorageService.parseIncomingFile(uploadedFile || signatureInput, {
      defaultName: `signature_${signer?.role || 'staff'}`,
      kind: 'signature',
    });

    if (!incoming) {
      const err = new Error(
        'E-signature image is required. Upload a PNG, JPG, or WEBP signature image or provide a base64 data URL.'
      );
      err.status = 400;
      err.code = 'MISSING_SIGNATURE_IMAGE';
      throw err;
    }

    const stored = await FileStorageService.uploadFile({
      fileName: incoming.fileName,
      buffer: incoming.buffer,
      mimeType: incoming.mimeType,
      category: 'signatures',
      scopeId: String(documentId),
      kind: 'signature',
    });

    // Keep inline dataUrl for compact signature images (<= 256 KB) for instant UI rendering
    const inlineDataUrl =
      incoming.buffer.length <= 256 * 1024
        ? `data:${stored.mimeType};base64,${incoming.buffer.toString('base64')}`
        : null;

    const signatureId = crypto.randomUUID();
    const officeName = ROLE_TO_OFFICE_NAME[signer.role] || signer.roleLabel || 'College Secretary';
    const signedAt = new Date().toISOString();

    const baseSignatureUrl = `/api/documents/${documentId}/signatures/${signatureId}/preview`;
    const record = {
      signature_id: signatureId,
      document_id: documentId,
      signer_id: signer.id || signer.user_id || null,
      signer_name: String(signer.name || signer.email || 'Authorized Signatory').slice(0, 200),
      signer_role: String(signer.role || 'secretary').slice(0, 50),
      office_name: String(officeName).slice(0, 150),
      action_type: String(actionType || 'Signed').slice(0, 50),
      revision_no: Number(revisionNo) || 1,
      signature_url: encodePlacementIntoUrl(baseSignatureUrl, placement),
      storage_path: stored.storagePath,
      signature_data: inlineDataUrl,
      mime_type: stored.mimeType,
      signature_hash: stored.sha256,
      signed_at: signedAt,
    };

    const { data, error } = await supabase
      .from(TABLE)
      .insert(record)
      .select('*')
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        const list = fallbackSignaturesByDoc.get(String(documentId)) || [];
        list.push(record);
        fallbackSignaturesByDoc.set(String(documentId), list);
        return normalizeSignature(record);
      }
      throw error;
    }

    const savedRow = data && !Array.isArray(data) && data.signature_id ? data : record;
    const list = fallbackSignaturesByDoc.get(String(documentId)) || [];
    list.push(savedRow);
    fallbackSignaturesByDoc.set(String(documentId), list);
    return normalizeSignature(savedRow);
  },

  async getSignatureBinary(documentId, signatureId) {
    const sig = await this.getById(documentId, signatureId);
    if (!sig) {
      const err = new Error('E-signature record not found for this document.');
      err.status = 404;
      throw err;
    }

    if (sig.storagePath) {
      try {
        return await FileStorageService.downloadFile(sig.storagePath, {
          fallbackFileName: `signature_${sig.office}_${sig.revision}.png`,
          fallbackMimeType: sig.mimeType || 'image/png',
        });
      } catch {
        // Fall through to inline data URL if stored inline
      }
    }

    if (sig.image && String(sig.image).startsWith('data:')) {
      const parsed = FileStorageService.parseIncomingFile(sig.image, {
        defaultName: `signature_${sig.office}`,
        kind: 'signature',
      });
      if (parsed?.buffer) {
        return {
          buffer: parsed.buffer,
          mimeType: parsed.mimeType || sig.mimeType || 'image/png',
          fileName: parsed.fileName,
        };
      }
    }

    const err = new Error('E-signature image file is unavailable.');
    err.status = 404;
    throw err;
  },
};

module.exports = SignatureModel;
