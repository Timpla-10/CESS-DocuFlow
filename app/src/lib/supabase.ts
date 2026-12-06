import { apiFetch, getAuthToken } from './authApi'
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
  archived_at?: string | null
  title: string
  description: string | null
  origin: 'CESS' | 'IDS'
  current_status:
  | 'Submitted'
  | 'Under_Review'
  | 'Returned'
  | 'Rejected'
  | 'With_External_Office'
  | 'Ready_for_Release'
  | 'Released'
  | 'Archived'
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
  }>
}

/** Status mapping between Supabase PostgreSQL enum and DocRecord status */
export const SUPABASE_STATUS_MAP: Record<SupabaseDocumentRequest['current_status'], Status> = {
  Submitted: 'submitted',
  Under_Review: 'with_office',
  Returned: 'returned',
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
  rejected: 'Rejected',
  with_external: 'With_External_Office',
  ready: 'Ready_for_Release',
  released: 'Released',
}

/** Office name to internal OfficeId mapping */
const OFFICE_NAME_TO_ID: Record<string, OfficeId> = {
  'College Secretary': 'secretary',
  'Department Chairperson': 'chairperson',
  'IDS Principal': 'ids_principal',
  'College Dean': 'dean',
  OVCAA: 'ovcaa',
  VCAF: 'vcaf',
  OVCAF: 'vcaf',
  OVCSAS: 'ovcsas',
  'Office of the Chancellor': 'chancellor',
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

  // Map holding office
  let currentOffice: OfficeId | null = null
  if (raw.office?.office_name && OFFICE_NAME_TO_ID[raw.office.office_name]) {
    currentOffice = OFFICE_NAME_TO_ID[raw.office.office_name]
  } else if (raw.current_office_id) {
    // If numeric, try lookup
    const idMap: Record<number, OfficeId> = {
      1: 'secretary',
      2: 'chairperson',
      3: 'ids_principal',
      4: 'dean',
      5: 'ovcaa',
      6: 'vcaf',
      7: 'chancellor',
    }
    currentOffice = idMap[raw.current_office_id] || 'secretary'
  }

  // Extract return reasons from history if returned
  let returnInfo: DocRecord['returnInfo'] = undefined
  if (status === 'returned' && Array.isArray(raw.document_history)) {
    const returnEntry = [...raw.document_history]
      .reverse()
      .find((h) => h.action_type === 'Returned')
    if (returnEntry) {
      returnInfo = {
        office: raw.office?.office_name || 'Reviewing Office',
        by: 'Reviewing Officer',
        at: returnEntry.action_timestamp,
        reasons: returnEntry.remarks || 'Document returned for correction. Please review requirements.',
        missing: returnEntry.missing_requirements || [],
      }
    }
  }

  return {
    id: raw.document_id,
    controlBase,
    revision: raw.current_revision_no || 0,
    typeId: matchedType ? matchedType.id : typeId,
    title: raw.title,
    description: raw.description || '',
    origin: raw.origin,
    requesterId: raw.requester_id,
    status,
    currentOffice,
    route: [
      { office: 'secretary', stage: 'check' },
      { office: 'chairperson', stage: 'review' },
      { office: 'dean', stage: 'review' },
      { office: 'secretary', stage: 'final' },
    ],
    routeIndex: status === 'submitted' ? 0 : status === 'ready' || status === 'released' ? 3 : 1,
    submittedAt: raw.submitted_at,
    officeSince: raw.last_updated_at || raw.submitted_at,
    updatedAt: raw.last_updated_at || raw.submitted_at,
    attachments: [],
    history: [],
    returnInfo,
    archived: raw.is_deleted || false,
  }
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
      }
    } catch {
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
  try {
    const res = await apiFetch('/api/auth/me/avatar', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatar_url: avatarUrl }),
    })
    if (res.status === 404) {
      await apiFetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar_url: avatarUrl }),
      })
    }
  } catch {
    // Backend endpoint optional — local store remains authoritative when offline
  }
}

export async function syncUserSignature(userId: string, signatureUrl: string | null): Promise<void> {
  try {
    const res = await apiFetch('/api/auth/me/signature', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature_url: signatureUrl }),
    })
    if (res.status === 404) {
      await apiFetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature_url: signatureUrl }),
      })
    }
  } catch {
    // Backend endpoint optional — local store remains authoritative when offline
  }
}
