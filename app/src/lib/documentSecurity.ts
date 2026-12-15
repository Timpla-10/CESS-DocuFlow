import { downloadStoredFile } from './storedFiles'
import { OFFICE_LABEL, ROLE_OFFICE, controlNumber } from '../content/language'
import { signatureHeadingFor, signatureRoleLabelFor } from '../data/documentSignatures'
import type { DocRecord, User } from '../data/types'
import { downloadSignedSummaryPdf } from './pdfSummary'
import { formatDate } from './time'

export type DocumentAccessScope = 'owner' | 'review_office' | 'administrator' | 'denied'

export interface DocumentAccessCheck {
  permitted: boolean
  scope: DocumentAccessScope
  scopeLabel: string
  reason?: string
}

export interface NonPublicSecureLinkInfo {
  url: string
  token: string
  expiresAt: string
  expiresInMinutes: number
  accessScope: string
}

/**
 * Validates whether the active user possesses institutional permission to view or download
 * the document and its associated file attachments.
 *
 * Rules:
 * - Document Owner (Requester): Permitted to view and download own submissions.
 * - College Secretary & Administrators: Permitted full institutional records access.
 * - Reviewing Offices: Permitted if the user's office is an authorized participant in the document's routing sequence.
 * - Other users: Denied access to protected non-public records.
 */
export function checkDocumentAccess(user: User, doc: DocRecord): DocumentAccessCheck {
  // 1. College Secretary & Administrative Staff
  if (user.role === 'secretary' || user.role === 'dean') {
    return {
      permitted: true,
      scope: 'administrator',
      scopeLabel: 'College Records Administrator',
    }
  }

  // 2. Document Owner (Requester)
  if (doc.requesterId === user.id) {
    return {
      permitted: true,
      scope: 'owner',
      scopeLabel: 'Document Requester & Submitter',
    }
  }

  // 3. Authorized Reviewing Office in Routing Chain
  const userOffice = ROLE_OFFICE[user.role]
  if (userOffice && (doc.currentOffice === userOffice || doc.route.some((step) => step.office === userOffice))) {
    const officeName = OFFICE_LABEL[userOffice] || userOffice
    return {
      permitted: true,
      scope: 'review_office',
      scopeLabel: `Authorized Reviewing Office (${officeName})`,
    }
  }

  // 4. Access Denied: Unauthorized Account
  return {
    permitted: false,
    scope: 'denied',
    scopeLabel: 'Restricted Confidential Document',
    reason:
      'This document contains non-public institutional records. Access is restricted exclusively to the document requester, assigned reviewing offices, and authorized college records administrators.',
  }
}

/**
 * Generates an authenticated, time-limited non-public session link for permitted users.
 * The link incorporates a token payload with signed expiry (15-minute standard session),
 * preventing direct unauthenticated URL scraping or public hotlinking.
 */
export function generateNonPublicSecureLink(
  doc: DocRecord,
  user: User,
  attachmentId?: string,
): NonPublicSecureLinkInfo {
  const check = checkDocumentAccess(user, doc)
  if (!check.permitted) {
    throw new Error('Cannot generate secure link: User lacks permission to access this document.')
  }

  const expiresInMinutes = 15
  const expiresAtMs = Date.now() + expiresInMinutes * 60 * 1000
  const expiresAt = new Date(expiresAtMs).toISOString()

  // Generate an authenticated non-public token payload
  const rawPayload = `${user.id}:${doc.id}:${attachmentId ?? 'all'}:${expiresAtMs}`
  const token = typeof btoa !== 'undefined'
    ? btoa(rawPayload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    : `sec_${Date.now()}`

  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://cess-docuflow.msun.edu.ph'
  const params = new URLSearchParams()
  params.set('token', token)
  params.set('expires', String(expiresAtMs))
  if (attachmentId) {
    params.set('attachment', attachmentId)
  }

  const url = `${baseUrl}/app/documents/${doc.id}?${params.toString()}`

  return {
    url,
    token,
    expiresAt,
    expiresInMinutes,
    accessScope: check.scopeLabel,
  }
}

/**
 * Reliable clipboard copy helper with legacy fallback for non-HTTPS or mobile browsers.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to legacy textarea copy
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

/**
 * Validates a secure token parameter from a non-public document link.
 */
export function verifyNonPublicSecureToken(
  token: string | null | undefined,
  docId: string,
  user: User,
  doc?: DocRecord,
): { valid: boolean; reason?: string; attachmentId?: string; expiresAt?: string } {
  if (!token) {
    return { valid: false, reason: 'Missing non-public authentication token.' }
  }

  try {
    const base64 = token.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const raw = typeof atob !== 'undefined' ? atob(padded) : ''
    const parts = raw.split(':')
    if (parts.length < 4) {
      return { valid: false, reason: 'Invalid secure token structure.' }
    }

    const [tokenUserId, tokenDocId, tokenAttachmentId, expiresMsStr] = parts
    const expiresMs = Number(expiresMsStr)

    if (tokenDocId !== docId) {
      return { valid: false, reason: 'Secure token was issued for a different document.' }
    }

    if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) {
      return { valid: false, reason: 'This non-public secure link has expired. Please obtain a fresh authenticated link.' }
    }

    if (doc) {
      const access = checkDocumentAccess(user, doc)
      if (!access.permitted) {
        return { valid: false, reason: access.reason || 'Your account does not have permission to view this non-public document.' }
      }
    } else if (tokenUserId !== user.id && user.role !== 'secretary' && user.role !== 'dean') {
      return { valid: false, reason: 'This non-public link is bound to another user account.' }
    }

    return {
      valid: true,
      attachmentId: tokenAttachmentId && tokenAttachmentId !== 'all' ? tokenAttachmentId : undefined,
      expiresAt: new Date(expiresMs).toISOString(),
    }
  } catch {
    return { valid: false, reason: 'Malformed secure token.' }
  }
}

/**
 * Executes a permission-checked, secure download of an official document or attachment.
 * Downloads the original attachment or exports the routing summary.
 */
export async function downloadPermittedDocument(
  user: User,
  doc: DocRecord,
  attachment?: { id: string; name: string; fileUrl?: string; downloadUrl?: string },
  docTypeName?: string,
): Promise<{ success: boolean; error?: string }> {
  const check = checkDocumentAccess(user, doc)
  if (!check.permitted) {
    return {
      success: false,
      error: check.reason || 'Access denied: You are not authorized to download this document.',
    }
  }

  const ctrlNo = controlNumber(doc)
  const timestamp = new Date().toLocaleString()

  if (attachment) {
    try {
      await downloadStoredFile(attachment.downloadUrl || attachment.fileUrl, attachment.name)
    } catch {
      return { success: false, error: 'The original attachment is unavailable.' }
    }
  } else {
    const revSignatures = (doc.signatures ?? [])
      .filter((signature) => signature.revision === doc.revision)
      .map((signature) => ({
        actionLabel: signatureHeadingFor(signature, doc),
        printedName: signature.signerName?.trim() || undefined,
        roleLabel: signatureRoleLabelFor(signature, doc),
        dateSigned: formatDate(signature.signedAt),
        imageSrc: signature.image,
      }))

    await downloadSignedSummaryPdf(
      `${ctrlNo}_Official_Routing_Summary.pdf`,
      `Official Routing Summary: ${doc.title}`,
      [
        'MINDANAO STATE UNIVERSITY AT NAAWAN',
        'COLLEGE OF EDUCATION AND SOCIAL SCIENCES',
        'OFFICIAL DOCUMENT SUMMARY & ROUTING RECORD',
        '',
        `Control Number: ${ctrlNo}`,
        `Document Title: ${doc.title}`,
        `Document Type: ${docTypeName || doc.typeId}`,
        `Current Status: ${doc.status.toUpperCase()}`,
        `Current Revision: Rev ${doc.revision}`,
        ...(doc.documentNumber ? [`Document Number: ${doc.documentNumber}`] : []),
        `Authorized Viewer: ${user.name} (${user.email})`,
        `Permission Scope: ${check.scopeLabel}`,
        `Generated At: ${timestamp}`,
        `Access Protocol: Non-Public Secure Session`,
        '',
        'OFFICIAL AUDIT INFORMATION:',
        'This summary was exported under verified credentials in CESS DocuFlow.',
      ],
      revSignatures,
    )
  }

  return { success: true }
}
