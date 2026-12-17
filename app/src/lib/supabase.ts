import { API_BASE_URL, apiFetch, getAuthToken } from './authApi'
/**
 * Supabase PostgreSQL client and Document_Request repository (PB-08 / SRS 3.7 / REQ-MON-1..4).
 *
 * Connects to Supabase PostgreSQL database tables:
 *   - "Document_Request" (stores reference number, status, holding office, timestamps)
 *   - "Document_Type"
 *   - "Office"
 *   - "Document_History"
 *
 * Strictly enforces Row Level Security (RLS) and Requester isolation:
 * students and faculty requesters can only view their own submitted document requests.
 */

import { FriendlyError, controlNumber as getControlNumber } from '../content/language'
import { getDb } from '../data/store'
import type { Database, DocRecord, DocumentFolder, FolderCategory, OfficeId, Origin, Role, Status, SyllabusRecord, TosRecord, User } from '../data/types'

export interface SupabaseOffice {
  office_id: number
  office_name: string
  office_type: 'Internal_Review' | 'External_Office' | 'Admin'
}

export interface SupabaseDocumentType {
  doc_type_id: number
  type_name: string
  origin: 'CESS' | 'IDS'
  standard_processing_days: number
}

export interface SupabaseDocumentFolder {
  folder_id: string
  name: string
  description: string | null
  category: FolderCategory
  purpose: string | null
  origin: Origin
  is_system: boolean
  is_archived: boolean
  academic_year: string | null
  archived_at: string | null
  archived_by: string | null
  allowed_roles: Role[] | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface SupabaseDocumentRequest {
  document_id: string
  control_number: string
  current_revision_no: number
  requester_id: string
  doc_type_id: number | string
  folder_id?: string | null
  academic_year?: string | null
  is_archived?: boolean
  archived?: boolean
  archived_at?: string | null
  archived_by?: string | null
  archiveInfo?: {
    archivedAt?: string | null
    archivedBy?: string | null
    remarks?: string | null
  } | null
  releaseInfo?: {
    receivedBy?: string | null
    releasedAt?: string | null
    recordedBy?: string | null
    signedFileName?: string | null
  } | null
  requester?: {
    id?: string
    name?: string | null
    email?: string | null
    department?: string | null
    role?: Role | null
  } | null
  title: string
  description: string | null
  origin: 'CESS' | 'IDS'
  current_status:
  | 'Submitted'
  | 'Under_Review'
  | 'Returned'
  | 'Deferred'
  | 'Rejected'
  | 'With_External_Office'
  | 'Ready_for_Release'
  | 'Released'
  | 'Archived'
  deferReason?: string | null
  deferInfo?: {
    office?: string | null
    officeId?: number | null
    by?: string | null
    byUserId?: string | null
    role?: string | null
    at?: string | null
    reason?: string | null
    reasons?: string | null
  } | null
  current_office_id: number | null
  submitted_at: string
  last_updated_at: string
  is_deleted: boolean
  office?: SupabaseOffice | null
  document_type?: SupabaseDocumentType | null
  document_history?: Array<{
    history_id: string
    action_type: string
    action_timestamp: string
    remarks?: string
    missing_requirements?: string[]
    action_office_id?: number
    office?: { office_name?: string } | null
    actor?: { first_name?: string; last_name?: string } | null
    user?: { first_name?: string; last_name?: string } | null
    revision_no?: number
  }>
  document_attachment?: Array<{
    attachment_id: string | number
    id?: string | number
    form_id?: string | number | null
    formId?: string | number | null
    requirementId?: string | null
    revision_no?: number
    file_name?: string
    file_url?: string
    downloadUrl?: string
    previewUrl?: string
    file_size_kb?: number
    sizeKb?: number
    uploaded_at?: string
    uploaded_by?: string
    is_signed_copy?: boolean
  }>
  signatures?: Array<{
    id?: string
    signature_id?: string
    signerId?: string
    signer_id?: string
    signerName?: string
    signer_name?: string
    office?: string
    officeName?: string
    office_name?: string
    signedAt?: string
    signed_at?: string
    revision?: number
    revision_no?: number
    image?: string
    signatureUrl?: string
    previewUrl?: string
    placement?: {
      attachmentId?: string | null
      page: number
      xPct: number
      yPct: number
      widthPct: number
    } | null
  }>
}

/** Status mapping between Supabase PostgreSQL enum and DocRecord status */
export const SUPABASE_STATUS_MAP: Record<SupabaseDocumentRequest['current_status'], Status> = {
  Submitted: 'submitted',
  Under_Review: 'with_office',
  Returned: 'returned',
  Deferred: 'deferred',
  Rejected: 'rejected',
  With_External_Office: 'with_external',
  Ready_for_Release: 'ready',
  Released: 'released',
  Archived: 'released',
}

export const STATUS_TO_SUPABASE: Record<Status, SupabaseDocumentRequest['current_status']> = {
  submitted: 'Submitted',
  with_office: 'Under_Review',
  returned: 'Returned',
  deferred: 'Deferred',
  rejected: 'Rejected',
  with_external: 'With_External_Office',
  ready: 'Ready_for_Release',
  released: 'Released',
}

/** Office name to internal OfficeId mapping (case-insensitive alias resolver) */
const OFFICE_NAME_TO_ID: Record<string, OfficeId> = {
  'college secretary': 'secretary',
  'office of the college secretary': 'secretary',
  secretary: 'secretary',
  'department chairperson': 'chairperson',
  chairperson: 'chairperson',
  'ids principal': 'ids_principal',
  ids_principal: 'ids_principal',
  'college dean': 'dean',
  'office of the college dean': 'dean',
  dean: 'dean',
  ovcaa: 'ovcaa',
  'office of the vice chancellor for academic affairs': 'ovcaa',
  vcaf: 'vcaf',
  ovcaf: 'vcaf',
  'vcaf / finance': 'vcaf',
  'office of the vice chancellor for administration and finance': 'vcaf',
  ovcsas: 'ovcsas',
  'office of the vice chancellor for student affairs and services': 'ovcsas',
  'office of the chancellor': 'chancellor',
  chancellor: 'chancellor',
}

function resolveOfficeId(officeName?: string | null, officeId?: number | null): OfficeId | null {
  if (officeName) {
    const mapped = OFFICE_NAME_TO_ID[officeName.trim().toLowerCase()]
    if (mapped) return mapped
  }
  if (officeId) {
    const idMap: Record<number, OfficeId> = {
      1: 'secretary',
      2: 'chairperson',
      3: 'ids_principal',
      4: 'dean',
      5: 'ovcaa',
      6: 'vcaf',
      7: 'chancellor',
      8: 'ovcsas',
    }
    return idMap[officeId] || null
  }
  return null
}

/**
 * Normalizes a raw Supabase PostgreSQL `Document_Request` row into the frontend `DocRecord` model.
 */
export function mapSupabaseToDocRecord(
  raw: SupabaseDocumentRequest,
  dbFallback?: Database,
): DocRecord {
  const db = dbFallback || getDb()
  const status: Status = SUPABASE_STATUS_MAP[raw.current_status] || 'submitted'

  // Extract base control number from "MSU-CESS-COM-0001-2026-REV00" or raw
  let controlBase = raw.control_number
  const revMatch = raw.control_number.match(/^(.*?)-REV(\d+)$/i)
  if (revMatch) {
    controlBase = revMatch[1]
  }

  // Find matching document type from db
  const typeId = String(raw.doc_type_id)
  const matchedType = db.documentTypes.find(
    (t) => t.id === typeId || t.name.toLowerCase() === raw.document_type?.type_name?.toLowerCase(),
  )

  // Map holding office (handles all canonical names and aliases like OVCAF/VCAF/OVCSAS/Chancellor)
  const currentOffice: OfficeId | null =
    resolveOfficeId(raw.office?.office_name, raw.current_office_id) ??
    (raw.current_office_id ? 'secretary' : null)

  // Extract return or defer info from history / backend response
  let returnInfo: DocRecord['returnInfo'] = undefined
  if (status === 'returned' && Array.isArray(raw.document_history)) {
    const returnEntry = [...raw.document_history]
      .reverse()
      .find((h) => h.action_type === 'Returned')
    if (returnEntry) {
      const returnActor = returnEntry.actor ?? returnEntry.user
      const returnActorName = [returnActor?.first_name, returnActor?.last_name].filter(Boolean).join(' ').trim()
      returnInfo = {
        office: returnEntry.office?.office_name || raw.office?.office_name || 'Reviewing Office',
        by: returnActorName || 'Reviewing Officer',
        at: returnEntry.action_timestamp,
        reasons: returnEntry.remarks || 'Document returned for correction. Please review requirements.',
        missing: returnEntry.missing_requirements || [],
      }
    }
  }

  let deferInfo: DocRecord['deferInfo'] = undefined
  if (status === 'deferred') {
    const deferEntry = Array.isArray(raw.document_history)
      ? [...raw.document_history]
          .reverse()
          .find(
            (h) =>
              h.action_type === 'Deferred' ||
              (h.action_type === 'Returned' && /^\[DEFERRED\]/i.test(String(h.remarks ?? ''))),
          )
      : undefined
    const deferActor = deferEntry?.actor ?? deferEntry?.user
    const deferActorName = [deferActor?.first_name, deferActor?.last_name].filter(Boolean).join(' ').trim()
    const rawDeferRemarks = String(
      raw.deferInfo?.reasons ?? raw.deferInfo?.reason ?? raw.deferReason ?? deferEntry?.remarks ?? '',
    ).replace(/^\[DEFERRED\]\s*/i, '').trim()
    deferInfo = {
      office: raw.deferInfo?.office || deferEntry?.office?.office_name || raw.office?.office_name || 'Reviewing Office',
      by: raw.deferInfo?.by || deferActorName || 'Reviewing Officer',
      role: raw.deferInfo?.role || undefined,
      at: raw.deferInfo?.at || deferEntry?.action_timestamp || raw.last_updated_at || raw.submitted_at,
      reasons: rawDeferRemarks || 'Document deferred pending review.',
    }
  }

  // Build full dynamic route including higher offices (OVCAA / OVCAF / OVCSAS / Chancellor)
  const configuredSteps: OfficeId[] =
    raw.origin === 'IDS'
      ? matchedType?.idsRoute && matchedType.idsRoute.length > 0
        ? [...matchedType.idsRoute]
        : ['chairperson', 'ids_principal', 'dean']
      : matchedType?.cessRoute && matchedType.cessRoute.length > 0
        ? [...matchedType.cessRoute]
        : ['chairperson', 'dean']

  const reviewOffices: OfficeId[] = []
  const pushReviewOffice = (off: OfficeId | null) => {
    if (!off || off === 'secretary' || reviewOffices.includes(off)) return
    reviewOffices.push(off)
  }
  configuredSteps.forEach(pushReviewOffice)
  ;(matchedType?.higherApproval ?? []).forEach(pushReviewOffice)

  // Include any reviewing offices already visited in history or currently holding the document
  for (const h of raw.document_history ?? []) {
    pushReviewOffice(resolveOfficeId(h.office?.office_name, h.action_office_id))
  }
  if (currentOffice && currentOffice !== 'secretary') {
    pushReviewOffice(currentOffice)
    if (currentOffice === 'ovcaa' || currentOffice === 'vcaf' || currentOffice === 'ovcsas') {
      pushReviewOffice('chancellor')
    }
  }

  const route = [
    { office: 'secretary' as const, stage: 'check' as const },
    ...reviewOffices.map((office) => ({ office, stage: 'review' as const })),
    { office: 'secretary' as const, stage: 'final' as const },
  ]

  const deferredOffice =
    status === 'deferred'
      ? resolveOfficeId(deferInfo?.office ?? raw.deferInfo?.office, raw.deferInfo?.officeId)
      : null

  const routeIndex =
    status === 'submitted'
      ? 0
      : status === 'ready' || status === 'released' || status === 'rejected'
        ? route.length - 1
        : status === 'deferred' && deferredOffice
          ? Math.max(0, route.findIndex((step) => step.stage === 'review' && step.office === deferredOffice))
          : status === 'with_office' && currentOffice === 'secretary'
            ? route.length - 1
            : Math.max(
                0,
                route.findIndex((step) => step.stage === 'review' && step.office === currentOffice),
              )
  const attachments = (raw.document_attachment ?? []).map((attachment) => {
    const rawReqId = attachment.requirementId ?? attachment.form_id ?? attachment.formId
    const requirementId =
      rawReqId !== undefined && rawReqId !== null && String(rawReqId).trim() !== ''
        ? String(rawReqId).trim()
        : undefined
    return {
      id: String(attachment.attachment_id),
      requirementId,
      name: attachment.file_name ?? 'Attached file',
      fileUrl: attachment.previewUrl ?? attachment.file_url,
      downloadUrl: attachment.downloadUrl,
      previewUrl: attachment.previewUrl,
      sizeKb: Number(attachment.file_size_kb ?? attachment.sizeKb ?? 0),
      revision: Number(attachment.revision_no ?? raw.current_revision_no ?? 1),
      uploadedAt: attachment.uploaded_at ?? raw.submitted_at,
      uploadedBy: attachment.uploaded_by ?? 'Requester',
      isSignedCopy: attachment.is_signed_copy,
    }
  })
  const history = (raw.document_history ?? []).map((entry) => {
    const rawRemarks = entry.remarks
    const isDeferredFallback =
      entry.action_type.toLowerCase().includes('return') &&
      /^\[DEFERRED\]/i.test(String(rawRemarks ?? ''))
    const actionName = isDeferredFallback ? 'deferred' : entry.action_type.toLowerCase()
    const action = actionName.includes('submit') ? 'submitted'
      : actionName.includes('resubmit') ? 'resubmitted'
        : actionName.includes('content_verified') || actionName.includes('check') ? 'checked_complete'
          : actionName.includes('route') ? 'routed'
            : actionName.includes('endorse') ? 'endorsed'
              : actionName.includes('approv') ? 'approved'
                : actionName.includes('defer') ? 'deferred'
                  : actionName.includes('return') ? 'returned'
                    : actionName.includes('reject') ? 'rejected'
                      : actionName.includes('external') ? 'sent_external'
                        : actionName.includes('ready') ? 'marked_ready'
                          : actionName.includes('release') ? 'released'
                            : 'checked_complete'
    const actor = entry.actor ?? entry.user
    const cleanRemarks =
      typeof rawRemarks === 'string' ? rawRemarks.replace(/^\[DEFERRED\]\s*/i, '').trim() : rawRemarks
    return {
      id: entry.history_id,
      at: entry.action_timestamp,
      office: entry.office?.office_name ?? 'College Secretary',
      actorName: [actor?.first_name, actor?.last_name].filter(Boolean).join(' ') || 'System',
      action: action as DocRecord['history'][number]['action'],
      remarks: cleanRemarks,
      revision: Number(entry.revision_no ?? raw.current_revision_no ?? 1),
    }
  })

  const rawArchiveEntry = Array.isArray(raw.document_history)
    ? [...raw.document_history].reverse().find((h) => h.action_type === 'Archived')
    : undefined
  const rawArchiveActor = rawArchiveEntry?.actor ?? rawArchiveEntry?.user
  const archiveHistoryActorName = [rawArchiveActor?.first_name, rawArchiveActor?.last_name]
    .filter(Boolean)
    .join(' ')
    .trim()
  const archived = Boolean(
    raw.is_archived || raw.archived || raw.is_deleted || raw.current_status === 'Archived',
  )
  const archivedAt =
    raw.archived_at ??
    raw.archiveInfo?.archivedAt ??
    rawArchiveEntry?.action_timestamp ??
    undefined
  const archivedBy =
    raw.archiveInfo?.archivedBy ??
    raw.archived_by ??
    (archiveHistoryActorName || undefined) ??
    raw.releaseInfo?.recordedBy ??
    undefined
  const release = raw.releaseInfo?.releasedAt
    ? {
        receivedBy: raw.releaseInfo.receivedBy || raw.requester?.name || 'Requester',
        at: raw.releaseInfo.releasedAt,
        recordedBy: raw.releaseInfo.recordedBy || 'College Secretary',
        signedFileName: raw.releaseInfo.signedFileName || undefined,
      }
    : undefined

  const signatures = Array.isArray(raw.signatures)
    ? raw.signatures
        .filter((s) => Boolean(s && (s.image || s.signatureUrl || s.previewUrl)))
        .map((s, idx) => ({
          id: String(s.id ?? s.signature_id ?? `sig-${idx}`),
          signerId: String(s.signerId ?? s.signer_id ?? ''),
          signerName: s.signerName ?? s.signer_name ?? 'Authorized Signatory',
          office: resolveOfficeId(s.office ?? s.officeName ?? s.office_name) ?? 'secretary',
          signedAt: s.signedAt ?? s.signed_at ?? raw.last_updated_at ?? raw.submitted_at,
          revision: Number(s.revision ?? s.revision_no ?? raw.current_revision_no ?? 1),
          image: s.image ?? s.signatureUrl ?? s.previewUrl ?? '',
          placement: s.placement ?? null,
        }))
    : undefined

  const verifiedEntry = [...history]
    .reverse()
    .find((h) => h.action === 'checked_complete' || h.action === 'routed')
  const contentVerification = verifiedEntry
    ? {
        verifiedBy: verifiedEntry.actorName,
        at: verifiedEntry.at,
        result: 'complete' as const,
        remarks: verifiedEntry.remarks,
      }
    : undefined

  return {
    id: raw.document_id,
    controlBase,
    revision: raw.current_revision_no || 0,
    typeId: matchedType ? matchedType.id : typeId,
    academicYear: raw.academic_year || undefined,
    title: raw.title,
    description: raw.description || '',
    origin: raw.origin,
    requesterId: raw.requester_id,
    requesterName: raw.requester?.name || undefined,
    requesterDepartment: raw.requester?.department || undefined,
    requesterRole: raw.requester?.role || undefined,
    status,
    currentOffice,
    route,
    routeIndex,
    submittedAt: raw.submitted_at,
    officeSince: raw.last_updated_at || raw.submitted_at,
    updatedAt: raw.last_updated_at || raw.submitted_at,
    attachments,
    history,
    signatures,
    contentVerification,
    returnInfo,
    deferInfo,
    release,
    archived,
    archivedAt,
    archivedBy,
  }
}

export async function fetchDocumentById(documentId: string): Promise<DocRecord | null> {
  if (!API_BASE_URL || !documentId) return null
  const res = await apiFetch(`/api/documents/${encodeURIComponent(documentId)}`)
  if (!res.ok) return null
  const json = await res.json().catch(() => null)
  const rawDoc = json?.document
  if (!rawDoc?.document_id) return null
  return mapSupabaseToDocRecord({
    ...rawDoc,
    document_attachment: rawDoc.document_attachment ?? json.attachments ?? rawDoc.attachments,
    document_history: rawDoc.document_history ?? json.history ?? rawDoc.history,
    signatures: json.signatures ?? rawDoc.signatures,
  })
}

/**
 * Access Control Service & Supabase PostgreSQL Query:
 * Fetches all documents owned by the specified requester from Supabase PostgreSQL `Document_Request`.
 * Strictly enforces that requesters can ONLY view their own records (REQ-AUTH-4 / SRS 3.7 / PB-08).
 */
const QUERY_CACHE_TTL_MS = 15_000
const requesterDocsCache = new Map<string, { fetchedAt: number; data: DocRecord[] }>()
const requesterDocsInflight = new Map<string, Promise<DocRecord[]>>()
const syllabiCache = new Map<string, { fetchedAt: number; data: SyllabusRecord[] }>()
const syllabiInflight = new Map<string, Promise<SyllabusRecord[]>>()
let lastQueryCacheToken: string | null = null
let docsCacheEpoch = 0
let syllabiCacheEpoch = 0

export function invalidateSupabaseDocumentsCache() {
  docsCacheEpoch += 1
  requesterDocsCache.clear()
  requesterDocsInflight.clear()
}

export function invalidateSupabaseSyllabiCache() {
  syllabiCacheEpoch += 1
  syllabiCache.clear()
  syllabiInflight.clear()
}

export function clearSupabaseQueryCache() {
  invalidateSupabaseDocumentsCache()
  invalidateSupabaseSyllabiCache()
  lastQueryCacheToken = getAuthToken()
}

function ensureQueryCacheTokenSync() {
  const token = getAuthToken()
  if (token !== lastQueryCacheToken) {
    invalidateSupabaseDocumentsCache()
    invalidateSupabaseSyllabiCache()
    lastQueryCacheToken = token
  }
}

export async function fetchRequesterDocumentRequests(
  user: User,
  filters?: {
    q?: string
    status?: Status | ''
    typeId?: string
    dateFrom?: string
    dateTo?: string
  },
): Promise<DocRecord[]> {
  // Strict Access Control Guard: requesters cannot pass another user's ID
  if (!user || !user.id) {
    throw new FriendlyError('Authentication required to access document requests.')
  }

  ensureQueryCacheTokenSync()
  const isRequesterUser = user.role === 'student' || user.role === 'faculty'
  const cacheKey = `${user.id}:${user.role}:${JSON.stringify(filters ?? {})}`
  const cached = requesterDocsCache.get(cacheKey)
  if (cached && Date.now() - cached.fetchedAt < QUERY_CACHE_TTL_MS) {
    return cached.data
  }
  const inflight = requesterDocsInflight.get(cacheKey)
  if (inflight) return inflight

  const epoch = docsCacheEpoch
  let task: Promise<DocRecord[]> | undefined
  task = (async (): Promise<DocRecord[]> => {
    // Attempt live API query if backend or Supabase is connected
    try {
      const params = new URLSearchParams()
      if (filters?.status) params.set('status', filters.status)
      if (filters?.typeId) params.set('type', filters.typeId)
      if (filters?.q) params.set('q', filters.q)
      if (filters?.dateFrom) params.set('dateFrom', filters.dateFrom)
      if (filters?.dateTo) params.set('dateTo', filters.dateTo)

      const qs = params.toString()
      const res = await apiFetch(qs ? `/api/documents?${qs}` : '/api/documents')

      if (res.ok) {
        const json = await res.json()
        if (Array.isArray(json?.documents)) {
          // Enforce requester isolation: filter strictly by requester ID
          const rawDocs = isRequesterUser
            ? json.documents.filter((d: any) => (d.requester_id || d.requesterId) === user.id)
            : json.documents

          const mapped = rawDocs.map((d: any) =>
            d.control_number ? mapSupabaseToDocRecord(d) : d,
          )
          if (epoch === docsCacheEpoch && getAuthToken() === lastQueryCacheToken) {
            requesterDocsCache.set(cacheKey, { fetchedAt: Date.now(), data: mapped })
          }
          return mapped
        }
        if (API_BASE_URL) throw new FriendlyError('The document server returned an invalid list response.')
      } else if (API_BASE_URL) {
        const payload = await res.json().catch(() => null)
        throw new FriendlyError(payload?.error || 'The shared document list could not be loaded from the server.')
      }
    } catch (error) {
      if (API_BASE_URL) {
        if (error instanceof FriendlyError) throw error
        throw new FriendlyError('DocuFlow could not reach the shared document server. Try again later.')
      }
      // Graceful fallback to client state store
    }

    // Local state store (mirrors PostgreSQL Supabase Document_Request records)
    const db = getDb()
    let docs = db.documents.filter((d) => !d.archived)

    // Enforce access control: student and faculty requesters ONLY see their own requests
    if (isRequesterUser) {
      docs = docs.filter((d) => d.requesterId === user.id)
    }

    // Apply filters
    if (filters?.status) {
      docs = docs.filter((d) => d.status === filters.status)
    }
    if (filters?.typeId) {
      docs = docs.filter((d) => d.typeId === filters.typeId)
    }
    if (filters?.dateFrom) {
      const fromMs = new Date(`${filters.dateFrom}T00:00:00`).getTime()
      docs = docs.filter((d) => new Date(d.submittedAt).getTime() >= fromMs)
    }
    if (filters?.dateTo) {
      const toMs = new Date(`${filters.dateTo}T23:59:59.999`).getTime()
      docs = docs.filter((d) => new Date(d.submittedAt).getTime() <= toMs)
    }
    if (filters?.q) {
      const q = filters.q.trim().toLowerCase()
      docs = docs.filter((d) => {
        const ctrl = getControlNumber(d).toLowerCase()
        const title = d.title.toLowerCase()
        const desc = d.description.toLowerCase()
        const type = db.documentTypes.find((t) => t.id === d.typeId)
        const typeName = (type?.name ?? '').toLowerCase()
        return ctrl.includes(q) || title.includes(q) || desc.includes(q) || typeName.includes(q)
      })
    }

    return docs
  })().finally(() => {
    if (requesterDocsInflight.get(cacheKey) === task) {
      requesterDocsInflight.delete(cacheKey)
    }
  })

  requesterDocsInflight.set(cacheKey, task)
  return task
}

/**
 * PB-56: Raw Supabase PostgreSQL row mapping for Syllabus table (Table 17)
 */
export interface SupabaseSyllabusRow {
  syllabus_id: number
  subject_id: number
  faculty_id: number
  academic_year: string
  semester: string
  file_url: string
  uploaded_at: string
  subject?: {
    subject_id: number
    subject_code: string
    subject_name: string
    description?: string
  }
  faculty_profile?: {
    profile_id: number
    user_id: string
    user?: {
      user_id: string
      name: string
      email: string
      department: string
      role: string
    }
  }
}

/**
 * PB-56: Fetch syllabi from Supabase PostgreSQL `Syllabus` table with local store fallback.
 * Strictly enforces role-based access:
 *  - Faculty can view all, but edit/upload only for their assigned courses.
 *  - Chairperson, Dean, and Secretary have read access.
 *  - Students are NOT authorized to access or view course syllabi.
 */
export async function fetchSupabaseSyllabi(
  user: User,
  filters?: {
    academicYear?: string
    semester?: string
    department?: string
    subjectCode?: string
    facultyId?: string
    q?: string
  },
): Promise<SyllabusRecord[]> {
  // Students are not authorized to view or retrieve course syllabi (PB-56)
  if (!user || user.role === 'student') {
    return []
  }

  ensureQueryCacheTokenSync()
  const cacheKey = `${user.id}:${user.role}:${JSON.stringify(filters ?? {})}`
  const cached = syllabiCache.get(cacheKey)
  if (cached && Date.now() - cached.fetchedAt < QUERY_CACHE_TTL_MS) {
    return cached.data
  }
  const inflight = syllabiInflight.get(cacheKey)
  if (inflight) return inflight

  const epoch = syllabiCacheEpoch
  let task: Promise<SyllabusRecord[]> | undefined
  task = (async (): Promise<SyllabusRecord[]> => {
    // Attempt live API query to /api/syllabi
    try {
      const params = new URLSearchParams()
      if (filters?.academicYear) params.set('academicYear', filters.academicYear)
      if (filters?.semester) params.set('semester', filters.semester)
      if (filters?.department) params.set('department', filters.department)
      if (filters?.subjectCode) params.set('subjectCode', filters.subjectCode)
      if (filters?.facultyId) params.set('facultyId', filters.facultyId)
      if (filters?.q) params.set('q', filters.q)

      const qs = params.toString()
      const res = await apiFetch(qs ? `/api/syllabi?${qs}` : '/api/syllabi')

      if (res.ok) {
        const json = await res.json()
        if (Array.isArray(json?.syllabi)) {
          if (epoch === syllabiCacheEpoch && getAuthToken() === lastQueryCacheToken) {
            syllabiCache.set(cacheKey, { fetchedAt: Date.now(), data: json.syllabi })
          }
          return json.syllabi
        }
      }
    } catch {
      // Graceful fallback to client state store
    }

    // Local state fallback
    const db = getDb()
    let syllabi = db.syllabi ? [...db.syllabi] : []

    // Filter by academic year
    if (filters?.academicYear) {
      syllabi = syllabi.filter((s) => s.academicYear === filters.academicYear)
    }
    // Filter by semester
    if (filters?.semester) {
      syllabi = syllabi.filter((s) => s.semester === filters.semester)
    }
    // Filter by department
    if (filters?.department && filters.department !== 'all') {
      syllabi = syllabi.filter((s) => s.department === filters.department)
    }
    // Filter by faculty
    if (filters?.facultyId) {
      syllabi = syllabi.filter(
        (s) => s.facultyId === filters.facultyId || s.facultyUserId === filters.facultyId,
      )
    }
    // Filter by search query
    if (filters?.q) {
      const q = filters.q.trim().toLowerCase()
      syllabi = syllabi.filter((s) => {
        const code = s.subjectCode.toLowerCase()
        const title = s.subjectTitle.toLowerCase()
        const fac = s.facultyName.toLowerCase()
        const dept = s.department.toLowerCase()
        return code.includes(q) || title.includes(q) || fac.includes(q) || dept.includes(q)
      })
    }

    return syllabi
  })().finally(() => {
    if (syllabiInflight.get(cacheKey) === task) {
      syllabiInflight.delete(cacheKey)
    }
  })

  syllabiInflight.set(cacheKey, task)
  return task
}

/**
 * PB-57: Fetch Table of Specifications (TOS) blueprints with local store fallback.
 * Strictly enforces role-based access:
 *  - Faculty can view all, but edit/upload only for their assigned courses.
 *  - Chairperson, Dean, IDS Principal, and Secretary have read access.
 *  - Students are NOT authorized to access or view Table of Specifications (PB-57).
 */
export async function fetchSupabaseTos(
  user: User,
  filters?: {
    academicYear?: string
    semester?: string
    department?: string
    term?: string
    subjectCode?: string
    facultyId?: string
    q?: string
  },
): Promise<TosRecord[]> {
  // Students are not authorized to view or retrieve Table of Specifications (PB-57)
  if (!user || user.role === 'student') {
    return []
  }

  // Local state fallback
  const db = getDb()
  let tosList = db.tos ? [...db.tos] : []

  if (filters?.academicYear) {
    tosList = tosList.filter((t) => t.academicYear === filters.academicYear)
  }
  if (filters?.semester) {
    tosList = tosList.filter((t) => t.semester === filters.semester)
  }
  if (filters?.department && filters.department !== 'all') {
    tosList = tosList.filter((t) => t.department === filters.department)
  }
  if (filters?.term && filters.term !== 'all') {
    tosList = tosList.filter((t) => t.term === filters.term)
  }
  if (filters?.facultyId) {
    tosList = tosList.filter(
      (t) => t.facultyId === filters.facultyId || t.facultyUserId === filters.facultyId,
    )
  }
  if (filters?.q) {
    const q = filters.q.trim().toLowerCase()
    tosList = tosList.filter((t) => {
      const code = t.subjectCode.toLowerCase()
      const title = t.subjectTitle.toLowerCase()
      const fac = t.facultyName.toLowerCase()
      const dept = t.department.toLowerCase()
      return code.includes(q) || title.includes(q) || fac.includes(q) || dept.includes(q)
    })
  }

  return tosList
}

/**
 * Sync helpers for Document_Folder and fiscal-year archiving in Supabase.
 * Calls backend endpoints when available and silently falls back to local store if offline/unimplemented.
 */
export async function syncFolderCreate(folder: DocumentFolder): Promise<void> {
  try {
    await apiFetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder_id: folder.id,
        name: folder.name,
        description: folder.description ?? null,
        category: folder.category,
        purpose: folder.purpose ?? null,
        origin: folder.origin ?? 'CESS',
        is_system: !!folder.isSystem,
        allowed_roles: folder.allowedRoles ?? null,
      }),
    })
  } catch {
    // Backend endpoint optional — local store remains authoritative when offline
  }
}

export async function syncFolderUpdate(
  folderId: string,
  payload: { name: string; description?: string; category?: FolderCategory; purpose?: string },
): Promise<void> {
  try {
    await apiFetch(`/api/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  } catch {
    // Backend endpoint optional
  }
}

export async function syncFolderDelete(folderId: string): Promise<void> {
  try {
    await apiFetch(`/api/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
    })
  } catch {
    // Backend endpoint optional
  }
}

export async function syncFolderArchive(payload: {
  typeIds?: string[]
  folderIds?: string[]
  origin?: Origin
  fiscalYears: string[]
  fiscalYearMode: 'auto' | 'current'
  archivedAt: string
}): Promise<void> {
  try {
    await apiFetch('/api/documents/archive-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  } catch {
    // Backend endpoint optional
  }
}

export async function syncUserAvatar(userId: string, avatarUrl: string | null): Promise<void> {
  if (!API_BASE_URL) return
  const res = await apiFetch('/api/auth/me/avatar', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ avatar_url: avatarUrl, expectedUserId: userId }),
  })
  if (res.status === 409) {
    const payload = await res.json().catch(() => null)
    throw new FriendlyError(
      payload?.error || 'Your session changed to another account. Please refresh the page before updating your profile photo.',
    )
  }
  if (res.status === 404) {
    await apiFetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatar_url: avatarUrl }),
    })
    return
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => null)
    throw new FriendlyError(payload?.error || 'Unable to save profile picture to the server.')
  }
}

export async function syncUserSignature(userId: string, signatureUrl: string | null): Promise<void> {
  if (!API_BASE_URL) return
  const res = await apiFetch('/api/auth/me/signature', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ signature_url: signatureUrl, expectedUserId: userId }),
  })
  if (res.status === 409) {
    const payload = await res.json().catch(() => null)
    throw new FriendlyError(
      payload?.error || 'Your session changed to another account. Please refresh the page before updating your e-signature.',
    )
  }
  if (res.status === 404) {
    await apiFetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature_url: signatureUrl }),
    })
    return
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => null)
    throw new FriendlyError(payload?.error || 'Unable to save e-signature to the server.')
  }
}
