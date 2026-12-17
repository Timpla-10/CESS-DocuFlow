/**
 * Browser store for locally created records and cached server data.
 */
import { useSyncExternalStore } from 'react'
import { FriendlyError, MESSAGES, docAcademicYear, fiscalYearForDate } from '../content/language'
import { API_BASE_URL, apiFetch, assertApiConfigured, postJson, requestJson, storeAuthToken } from '../lib/authApi'
import { clearSupabaseQueryCache, fetchDocumentById, fetchRequesterDocumentRequests, invalidateSupabaseDocumentsCache, invalidateSupabaseSyllabiCache, mapSupabaseToDocRecord, syncFolderArchive, syncFolderCreate, syncFolderDelete, syncFolderUpdate, syncUserAvatar, syncUserSignature, type SupabaseDocumentRequest } from '../lib/supabase'
import { respondToConsultation, submitConsultation } from './consultations'
import { createCustomDocumentTypes, isCustomDocumentType } from './customDocumentTypes'
import * as engine from './engine'
import { DB_VERSION, createDatabase } from './database'
import { submitServiceFeedback } from './serviceFeedback'
import { facultyAccount } from './facultyDirectory'
import type {
  Database,
  DocumentFolder,
  DocumentType,
  ExternalOfficeId,
  ExternalOfficeItem,
  ExternalReturnOutcome,
  FacultyEntry,
  FolderCategory,
  Notice,
  NoticeAudience,
  NotificationKind,
  NotificationLog,
  NoticeStatus,
  NotificationPreference,
  OfficeId,
  Origin,
  Role,
  SyllabusRecord,
  SyllabusTemplate,
  SyllabusVersion,
  TosCognitiveLevels,
  TosRecord,
  User,
  WhitelistEntry,
} from './types'

const KEY = 'docuflow.db'
const SESSION_KEY = 'docuflow.session'
const ID_NUMBER_CACHE_KEY = 'docuflow.user-id-numbers'
const REMOVED_USERS_KEY = 'docuflow.removed-users'
const listeners = new Set<() => void>()

type RemovedUsersCache = { ids: string[]; emails: string[] }

let removedUsersMemo: RemovedUsersCache | null = null
let idNumberCacheMemo: Record<string, string> | null = null
let idNumberCacheDirty = false

function loadRemovedUsers(): RemovedUsersCache {
  if (removedUsersMemo) return removedUsersMemo
  try {
    const raw = localStorage.getItem(REMOVED_USERS_KEY)
    if (!raw) {
      removedUsersMemo = { ids: [], emails: [] }
      return removedUsersMemo
    }
    const parsed = JSON.parse(raw) as Partial<RemovedUsersCache>
    const ids = Array.isArray(parsed.ids) ? parsed.ids : []
    const hadLegacyEmails = Array.isArray(parsed.emails) && parsed.emails.length > 0
    removedUsersMemo = { ids, emails: [] }
    // Auto-purge legacy email-based entries from localStorage so recreated accounts are never ghost-hidden
    if (hadLegacyEmails) {
      localStorage.setItem(REMOVED_USERS_KEY, JSON.stringify(removedUsersMemo))
    }
    return removedUsersMemo
  } catch {
    removedUsersMemo = { ids: [], emails: [] }
    return removedUsersMemo
  }
}

function markUserRemoved(id?: string) {
  try {
    const cache = loadRemovedUsers()
    if (id && !cache.ids.includes(id)) {
      cache.ids.push(id)
      localStorage.setItem(REMOVED_USERS_KEY, JSON.stringify(cache))
    }
  } catch {
    // Ignore storage quota errors
  }
}

function unmarkUserRemoved(id?: string, email?: string) {
  try {
    const cache = loadRemovedUsers()
    const cleanEmail = (email ?? '').trim().toLowerCase()
    const nextIds = id ? cache.ids.filter((item) => item !== id) : cache.ids
    const nextEmails = cleanEmail ? cache.emails.filter((item) => item !== cleanEmail) : cache.emails
    if (nextIds.length !== cache.ids.length || nextEmails.length !== cache.emails.length) {
      removedUsersMemo = { ids: nextIds, emails: nextEmails }
      localStorage.setItem(REMOVED_USERS_KEY, JSON.stringify(removedUsersMemo))
    }
  } catch {
    // Ignore storage errors
  }
}

function isUserRemoved(id?: string, _email?: string, cache = loadRemovedUsers()): boolean {
  // Match strictly by exact user ID — never filter server responses by email so recreated/re-registered accounts appear normally
  return Boolean(id) && cache.ids.includes(id!)
}

function loadIdNumberCache(): Record<string, string> {
  if (idNumberCacheMemo) return idNumberCacheMemo
  try {
    const raw = localStorage.getItem(ID_NUMBER_CACHE_KEY)
    if (!raw) {
      idNumberCacheMemo = {}
      return idNumberCacheMemo
    }
    const parsed = JSON.parse(raw)
    idNumberCacheMemo = parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
    return idNumberCacheMemo
  } catch {
    idNumberCacheMemo = {}
    return idNumberCacheMemo
  }
}

function flushIdNumberCache() {
  if (!idNumberCacheDirty || !idNumberCacheMemo) return
  idNumberCacheDirty = false
  try {
    localStorage.setItem(ID_NUMBER_CACHE_KEY, JSON.stringify(idNumberCacheMemo))
  } catch {
    // Ignore storage quota errors
  }
}

function forgetUserIdNumber(email?: string) {
  const cleanEmail = (email ?? '').trim().toLowerCase()
  if (!cleanEmail) return
  const cache = loadIdNumberCache()
  if (cleanEmail in cache) {
    delete cache[cleanEmail]
    idNumberCacheDirty = true
    flushIdNumberCache()
  }
}

function rememberUserIdNumber(email: string, idNumber?: string, deferFlush = false) {
  const cleanEmail = email.trim().toLowerCase()
  const cleanId = (idNumber ?? '').trim()
  if (!cleanEmail || !cleanId) return
  const cache = loadIdNumberCache()
  if (cache[cleanEmail] === cleanId) return
  cache[cleanEmail] = cleanId
  idNumberCacheDirty = true
  if (!deferFlush) flushIdNumberCache()
}

function getRememberedIdNumber(email: string): string | undefined {
  const cleanEmail = email.trim().toLowerCase()
  if (!cleanEmail) return undefined
  const value = loadIdNumberCache()[cleanEmail]
  return value ? value.trim() : undefined
}

function clearLegacyBrowserCache(clearSession: boolean) {
  removedUsersMemo = { ids: [], emails: [] }
  try {
    localStorage.removeItem(REMOVED_USERS_KEY)
    localStorage.removeItem(KEY)
    if (clearSession) {
      localStorage.removeItem(SESSION_KEY)
      storeAuthToken(null)
    }
  } catch {
    // Ignore storage access errors
  }
}

function load(): Database {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Database
      if (parsed && parsed.version === DB_VERSION) {
        if (!Array.isArray(parsed.users)) parsed.users = []
        if (!Array.isArray(parsed.documents)) parsed.documents = []
        if (!Array.isArray(parsed.faculty)) parsed.faculty = []
        // Strip legacy unlinked/demo faculty entries (e.g. backend baseline fac-1..fac-5 without a registered userId)
        parsed.faculty = parsed.faculty.filter((f) => Boolean(f.userId))
        if (!Array.isArray(parsed.documentTypes)) parsed.documentTypes = createCustomDocumentTypes()
        if (!Array.isArray(parsed.whitelist)) parsed.whitelist = []
        if (!Array.isArray(parsed.pendingRegistrations)) parsed.pendingRegistrations = []
        if (!Array.isArray(parsed.notifications)) parsed.notifications = []
        if (!Array.isArray(parsed.notices)) parsed.notices = []
        if (typeof parsed.counter !== 'number') parsed.counter = 0
        for (const u of parsed.users) {
          if (u.role === 'ids_principal' && !u.origin) {
            u.origin = 'IDS'
          }
          if (!u.notificationPreference) {
            u.notificationPreference = 'both'
          }
        }
        for (const type of createCustomDocumentTypes()) {
          if (!parsed.documentTypes.some((item) => item.id === type.id)) parsed.documentTypes.push(type)
        }
        for (const type of parsed.documentTypes) {
          const seen = new Set<string>()
          type.requirements = (type.requirements ?? []).map((req, idx) => {
            const rawId = req.id ? String(req.id).trim() : ''
            const invalid = !rawId || rawId === 'undefined' || rawId === 'null' || seen.has(rawId)
            const uniqueId = invalid ? `${type.id}-req-${idx}` : rawId
            seen.add(uniqueId)
            return uniqueId === req.id ? req : { ...req, id: uniqueId }
          })
        }
        return parsed
      }
    }
  } catch {
    /* Unreadable browser data cannot be loaded. */
  }
  // One-time automatic reset for pre-v19 browser caches (or missing v19 docuflow.db):
  // clears stale docuflow.removed-users (both IDs and emails) and stale docuflow.db snapshots.
  clearLegacyBrowserCache(Boolean(raw))
  return createDatabase()
}

let db: Database = load()
if (!Array.isArray(db.whitelist)) db.whitelist = []
if (!Array.isArray(db.pendingRegistrations)) db.pendingRegistrations = []
if (typeof db.counter !== 'number') db.counter = 0
persist()

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(db))
  } catch {
    /* storage full or unavailable — keep working in memory */
  }
}

function commit(next: Database, requirePersistence = false) {
  if (!Array.isArray(next.whitelist)) next.whitelist = []
  if (!Array.isArray(next.pendingRegistrations)) next.pendingRegistrations = []
  if (requirePersistence) localStorage.setItem(KEY, JSON.stringify(next))
  db = next
  if (!requirePersistence) persist()
  listeners.forEach((l) => l())
}

export function getDb(): Database {
  return db
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** React hook — re-renders whenever the data changes. */
export function useDb(): Database {
  return useSyncExternalStore(subscribe, getDb)
}

let cachedActiveUserId: string | null = null
let cachedActiveUserKey = ''
let cachedActiveUserRef: User | null = null

function getStableActiveUser(userId: string | null): User | null {
  if (!userId) {
    cachedActiveUserId = null
    cachedActiveUserKey = ''
    cachedActiveUserRef = null
    return null
  }
  const found = db.users.find((u) => u.id === userId && u.active) ?? null
  if (!found) {
    cachedActiveUserId = userId
    cachedActiveUserKey = ''
    cachedActiveUserRef = null
    return null
  }
  const serialized = JSON.stringify(found)
  if (cachedActiveUserId === userId && cachedActiveUserKey === serialized && cachedActiveUserRef) {
    return cachedActiveUserRef
  }
  cachedActiveUserId = userId
  cachedActiveUserKey = serialized
  cachedActiveUserRef = found
  return found
}

/**
 * React hook — subscribes strictly to the active signed-in user record and preserves
 * reference stability when unrelated store slices (documents, catalog, notifications) change.
 */
export function useActiveUser(userId: string | null): User | null {
  return useSyncExternalStore(subscribe, () => getStableActiveUser(userId))
}

/** Runs an engine action on a copy of the data, then saves it. */
async function mutate<T>(fn: (draft: Database, at: string) => T, requirePersistence = false): Promise<T> {
  const draft = structuredClone(db)
  if (!Array.isArray(draft.whitelist)) draft.whitelist = []
  if (!Array.isArray(draft.pendingRegistrations)) draft.pendingRegistrations = []
  if (typeof draft.counter !== 'number') draft.counter = 0

  try {
    const result = fn(draft, new Date().toISOString())
    commit(draft, requirePersistence)
    return result
  } catch (err) {
    if (err instanceof FriendlyError) throw err
    console.error(err)
    throw new FriendlyError(MESSAGES.saveFailed)
  }
}

/**
 * Runs a background server-sync update and skips commit / localStorage write / subscriber
 * notification when the synced slice is structurally identical to the current store state.
 */
async function mutateIfChanged(
  pickComparable: (state: Database) => unknown,
  fn: (draft: Database, at: string) => void,
): Promise<boolean> {
  const beforeJson = JSON.stringify(pickComparable(db))
  const draft = structuredClone(db)
  if (!Array.isArray(draft.whitelist)) draft.whitelist = []
  if (!Array.isArray(draft.pendingRegistrations)) draft.pendingRegistrations = []
  if (typeof draft.counter !== 'number') draft.counter = 0

  fn(draft, new Date().toISOString())
  if (JSON.stringify(pickComparable(draft)) === beforeJson) {
    return false
  }
  commit(draft, false)
  return true
}

type SyncResource =
  | 'documentCatalog'
  | 'directory'
  | 'accountManagement'
  | 'facultyDirectory'
  | 'syllabusTemplate'

const SYNC_TTL_MS: Record<SyncResource, number> = {
  documentCatalog: 60_000,
  directory: 60_000,
  accountManagement: 30_000,
  facultyDirectory: 60_000,
  syllabusTemplate: 60_000,
}

const syncLastFetchedAt: Partial<Record<SyncResource, number>> = {}
const syncInflight: Partial<Record<SyncResource, Promise<void>>> = {}
const syncResourceEpoch: Record<SyncResource, number> = {
  documentCatalog: 0,
  directory: 0,
  accountManagement: 0,
  facultyDirectory: 0,
  syllabusTemplate: 0,
}
let syncSessionEpoch = 0

function resetActiveUserSnapshot() {
  cachedActiveUserId = null
  cachedActiveUserKey = ''
  cachedActiveUserRef = null
}

function invalidateSyncCache(...resources: SyncResource[]) {
  const isFullReset = resources.length === 0
  const targets: SyncResource[] = isFullReset
    ? ['documentCatalog', 'directory', 'accountManagement', 'facultyDirectory', 'syllabusTemplate']
    : resources
  if (isFullReset) {
    syncSessionEpoch += 1
    resetActiveUserSnapshot()
    clearSupabaseQueryCache()
  }
  for (const key of targets) {
    syncResourceEpoch[key] += 1
    delete syncLastFetchedAt[key]
    delete syncInflight[key]
  }
}

function runDedupedSync(
  resource: SyncResource,
  force: boolean,
  fetcher: (isCurrent: () => boolean) => Promise<void>,
): Promise<void> {
  const existing = syncInflight[resource]
  if (existing && !force) return existing

  const lastAt = syncLastFetchedAt[resource] ?? 0
  if (!force && lastAt > 0 && Date.now() - lastAt < SYNC_TTL_MS[resource]) {
    return Promise.resolve()
  }

  const sessionAtStart = syncSessionEpoch
  const resourceEpochAtStart = syncResourceEpoch[resource]
  const isCurrent = () =>
    syncSessionEpoch === sessionAtStart && syncResourceEpoch[resource] === resourceEpochAtStart

  let task: Promise<void> | undefined
  task = (async () => {
    try {
      await fetcher(isCurrent)
      if (isCurrent()) {
        syncLastFetchedAt[resource] = Date.now()
      }
    } finally {
      if (syncInflight[resource] === task) {
        delete syncInflight[resource]
      }
    }
  })()

  syncInflight[resource] = task
  return task
}

interface CatalogType {
  id: string | number
  name: string
  audience?: DocumentType['audience'] | 'all'
  target_audience?: DocumentType['audience'] | 'all'
  configured_audience?: DocumentType['audience'] | 'all'
  origin?: Origin | 'ALL'
  summary: string
  standard_processing_days: number
  template_url?: string | null
  template_name?: string | null
  cess_route?: OfficeId[]
  ids_route?: OfficeId[]
  routing_steps?: OfficeId[]
  requirements?: {
    id?: string | number | null
    form_id?: string | number | null
    label: string
    required: boolean
    source?: string
    source_office?: string
    template_url?: string | null
    form_file_name?: string | null
    formName?: string | null
  }[]
}

function resolveCatalogAudience(type: CatalogType, existing?: DocumentType): DocumentType['audience'] {
  if (existing?.audience === 'student' || existing?.audience === 'faculty') {
    const serverExplicit = type.configured_audience ?? type.target_audience
    if (serverExplicit === 'student' || serverExplicit === 'faculty') return serverExplicit
    return existing.audience
  }
  const candidate = type.configured_audience ?? type.target_audience ?? type.audience
  if (candidate === 'faculty') return 'faculty'
  return 'student'
}

function mapCatalogType(type: CatalogType, existing?: DocumentType): DocumentType {
  const id = String(type.id)
  const rawDays = Number(type.standard_processing_days) || 3
  const seenReqIds = new Set<string>()
  const serverRoute = Array.isArray(type.routing_steps) && type.routing_steps.length > 0 ? type.routing_steps : undefined
  const unit = type.origin === 'ALL' ? undefined : type.origin ?? existing?.unit
  return {
    ...existing,
    id,
    name: type.name,
    audience: resolveCatalogAudience(type, existing),
    summary: type.summary,
    unit,
    templateUrl: type.template_url ?? existing?.templateUrl,
    templateName: type.template_name ?? existing?.templateName,
    cessRoute: type.cess_route ?? (unit === 'CESS' ? serverRoute : undefined) ?? existing?.cessRoute,
    idsRoute: type.ids_route ?? (unit === 'IDS' ? serverRoute : undefined) ?? existing?.idsRoute,
    processingDays: existing?.processingDays ?? [rawDays, Math.max(rawDays, rawDays + 2)],
    higherApproval: existing?.higherApproval ?? [],
    requirements: (type.requirements ?? []).map((item, idx) => {
      const rawId = item.id ?? item.form_id
      const candidate = rawId !== undefined && rawId !== null ? String(rawId).trim() : ''
      const hasValidId = Boolean(candidate && candidate !== 'undefined' && candidate !== 'null' && !seenReqIds.has(candidate))
      const reqId = hasValidId ? candidate : `${id}-req-${idx}`
      seenReqIds.add(reqId)
      const existingReq = existing?.requirements.find((r) => (hasValidId && r.id === reqId) || r.label === item.label)
      const rawSource = item.source ?? item.source_office ?? existingReq?.source
      const cleanSource = rawSource && rawSource !== 'Not specified' ? rawSource : undefined
      return {
        id: reqId,
        label: item.label,
        required: item.required,
        source: cleanSource,
        why: existingReq?.why,
        formUrl: item.template_url ?? existingReq?.formUrl,
        formName: item.form_file_name ?? item.formName ?? existingReq?.formName,
      }
    }),
  }
}

async function syncDocumentCatalog(force = false) {
  return runDedupedSync('documentCatalog', force, async (isCurrent) => {
    const { documentTypes } = await requestJson<{ documentTypes: CatalogType[] }>('/api/document-types')
    if (!isCurrent()) return
    await mutateIfChanged(
      (state) => state.documentTypes,
      (draft) => {
        const incomingIds = new Set(documentTypes.map((type) => String(type.id)))
        draft.documentTypes = draft.documentTypes.filter(
          (item) => incomingIds.has(item.id) || isCustomDocumentType(item.id),
        )
        for (const type of documentTypes) {
          const id = String(type.id)
          const index = draft.documentTypes.findIndex((item) => item.id === id)
          const existing = draft.documentTypes[index]
          const mapped = mapCatalogType(type, existing)
          if (existing) draft.documentTypes[index] = mapped
          else draft.documentTypes.push(mapped)
        }
      },
    )
  })
}

function applyDirectoryUsersToDraft(draft: Database, users: User[], removed: RemovedUsersCache) {
  // `/api/auth/directory` always returns the authoritative set of active registered faculty.
  // Prune any locally-cached active faculty accounts that are no longer active/registered.
  const activeFacultyIds = new Set(
    users.filter((entry) => entry.active && entry.role === 'faculty').map((entry) => entry.id),
  )
  draft.users = draft.users.filter(
    (entry) => !(entry.role === 'faculty' && entry.active && !activeFacultyIds.has(entry.id)),
  )
  for (const user of users) {
    if (isUserRemoved(user.id, user.email, removed)) continue
    const index = draft.users.findIndex((entry) => entry.id === user.id)
    const resolvedId = user.idNumber || (index >= 0 ? draft.users[index].idNumber : undefined) || getRememberedIdNumber(user.email)
    if (user.idNumber) rememberUserIdNumber(user.email, user.idNumber, true)
    if (index === -1) draft.users.push({ ...user, idNumber: resolvedId })
    else draft.users[index] = { ...draft.users[index], ...user, idNumber: resolvedId }
    if (user.role === 'faculty' && !draft.faculty.some((entry) => entry.userId === user.id || entry.name === user.name)) {
      draft.faculty.push({ id: user.id, userId: user.id, name: user.name, department: user.department, subjects: [] })
    }
  }
  flushIdNumberCache()
}

async function syncDirectory(force = false) {
  return runDedupedSync('directory', force, async (isCurrent) => {
    const { users } = await requestJson<{ users: User[] }>('/api/auth/directory')
    if (!isCurrent()) return
    const removed = loadRemovedUsers()
    await mutateIfChanged(
      (state) => ({ users: state.users, faculty: state.faculty }),
      (draft) => applyDirectoryUsersToDraft(draft, users, removed),
    )
  })
}

// Send any reminders that came due while the app was closed (REQ-NOT-3).
{
  const draft = structuredClone(db)
  const before = draft.notifications.length
  engine.runReminders(draft, Date.now())
  if (draft.notifications.length !== before) commit(draft)
}

export const api = {
  submitServiceFeedback: (user: User, input: Parameters<typeof submitServiceFeedback>[2]) =>
    mutate((d, at) => submitServiceFeedback(d, user, input, at), true),

  async signIn(email: string, password: string, rememberMe: boolean): Promise<User> {
    const result = await postJson<{ token?: string; user?: User }>('/api/auth/login', { email, password, rememberMe })
    if (!result.token || !result.user?.id || !result.user.active) throw new FriendlyError(MESSAGES.signInFailed)
    const user = result.user
    storeAuthToken(result.token, rememberMe)
    invalidateSyncCache()
    await mutate((draft) => {
      const index = draft.users.findIndex((entry) => entry.id === user.id || entry.email === user.email)
      const resolvedId = user.idNumber || (index >= 0 ? draft.users[index].idNumber : undefined) || getRememberedIdNumber(user.email)
      if (user.idNumber) rememberUserIdNumber(user.email, user.idNumber)
      if (index === -1) draft.users.push({ ...user, idNumber: resolvedId })
      else draft.users[index] = { ...draft.users[index], ...user, idNumber: resolvedId }
    })
    // Warm catalog & directory in the background instead of blocking sign-in navigation;
    // in-flight deduplication ensures landing pages reuse these promises rather than double-fetching.
    void Promise.allSettled([syncDocumentCatalog(true), syncDirectory(true)])
    return user
  },

  async signOut() {
    const request = apiFetch('/api/auth/logout', { method: 'POST' })
    storeAuthToken(null)
    invalidateSyncCache()
    await request.catch(() => undefined)
  },

  requestPasswordReset: (email: string) => postJson<{ success: boolean }>('/api/auth/forgot-password', { email }),

  confirmPasswordReset: (email: string, code: string, newPassword: string, confirmPassword: string) =>
    postJson<{ success: boolean }>('/api/auth/reset-password', { email, code, newPassword, confirmPassword }),

  changePassword: (currentPassword: string, newPassword: string, confirmPassword: string) =>
    postJson<{ success: boolean }>('/api/auth/change-password', { currentPassword, newPassword, confirmPassword }),

  submitConsultation: (user: User, input: Parameters<typeof submitConsultation>[2]) =>
    mutate((d, at) => submitConsultation(d, user, input, at), true),

  respondToConsultation: (user: User, requestId: string, input: Parameters<typeof respondToConsultation>[3]) =>
    mutate((d, at) => respondToConsultation(d, user, requestId, input, at), true),

  submitRequest: (user: User, input: Parameters<typeof engine.submitRequest>[2]) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL && !isCustomDocumentType(input.typeId)) {
      return (async () => {
        const response = await postJson<{ document?: SupabaseDocumentRequest }>('/api/documents', {
          typeId: input.typeId,
          title: input.title,
          description: input.description,
          origin: user.origin || 'CESS',
          files: input.files.filter((file) => !file.file).map((file) => ({
            form_id: file.requirementId && /^\d+$/.test(file.requirementId) ? Number(file.requirementId) : undefined,
            ...(file.requirementId ? { requirementId: file.requirementId } : {}),
            file_name: file.name,
            file_url: file.fileUrl,
            file_size_kb: file.sizeKb,
          })),
        })
        if (!response.document?.document_id) throw new FriendlyError('The server did not confirm the submitted document request.')
        const document = mapSupabaseToDocRecord(response.document)
        const uploadFailures: string[] = []
        for (const file of input.files.filter((item) => item.file)) {
          try {
            const body = new FormData()
            body.append('file', file.file!, file.name)
            body.append('file_name', file.name)
            if (file.requirementId) {
              body.append('requirementId', file.requirementId)
              if (/^\d+$/.test(file.requirementId)) body.append('form_id', file.requirementId)
            }
            const uploadResponse = await apiFetch(`/api/documents/${document.id}/attachments`, {
              method: 'POST',
              body,
            })
            const payload = await uploadResponse.json().catch(() => null)
            if (!uploadResponse.ok || !payload?.attachment) {
              throw new FriendlyError(payload?.error || `Could not upload ${file.name}.`)
            }
            const attachment = payload.attachment
            const resolvedRequirementId =
              attachment.requirementId != null && String(attachment.requirementId).trim() !== ''
                ? String(attachment.requirementId).trim()
                : attachment.form_id == null
                  ? file.requirementId
                  : String(attachment.form_id)
            document.attachments.push({
              id: String(attachment.attachment_id ?? attachment.id),
              requirementId: resolvedRequirementId,
              name: attachment.file_name ?? file.name,
              fileUrl: attachment.previewUrl ?? attachment.file_url,
              downloadUrl: attachment.downloadUrl,
              previewUrl: attachment.previewUrl,
              sizeKb: Number(attachment.file_size_kb ?? file.sizeKb),
              revision: Number(attachment.revision_no ?? document.revision),
              uploadedAt: attachment.uploaded_at ?? new Date().toISOString(),
              uploadedBy: user.name,
              isSignedCopy: Boolean(attachment.is_signed_copy),
            })
          } catch {
            uploadFailures.push(file.name)
          }
        }
        if (uploadFailures.length) document.attachmentUploadWarning = uploadFailures
        await mutate((draft) => {
          const index = draft.documents.findIndex((entry) => entry.id === document.id)
          if (index >= 0) draft.documents[index] = document
          else draft.documents.push(document)
          return document
        }, true)
        invalidateSupabaseDocumentsCache()
        return document
      })()
    }
    return mutate((d, at) => engine.submitRequest(d, user, input, at), isCustomDocumentType(input.typeId))
  },

  /** REQ-REC-8: College Secretary creates a record for a document received in person. */
  encodeWalkInRequest: (
    actor: User,
    { requesterId, ...input }: Parameters<typeof engine.submitRequest>[2] & { requesterId: string },
  ) => {
    invalidateSupabaseDocumentsCache()
    return mutate((d, at) => {
      if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary can encode walk-in documents.')
      const requester = d.users.find((u) => u.id === requesterId)
      if (!requester) throw new FriendlyError('Please select a valid requester account.')
      return engine.submitRequest(
        d,
        requester,
        {
          ...input,
          encodedBySecretary: true,
          encodedByName: actor.name,
        },
        at,
      )
    }, isCustomDocumentType(input.typeId))
  },

  resubmit: async (user: User, docId: string, input: Parameters<typeof engine.resubmit>[3]) => {
    // PB-18 / PB-19: Sync live backend if connected
    try {
      await apiFetch(`/api/documents/${docId}/resubmit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: input.title,
          description: input.description,
          document_number: input.documentNumber?.trim() || null,
          notes: input.note,
          files: input.files,
        }),
      })
    } catch {
      // Fallback gracefully to client store
    }
    invalidateSupabaseDocumentsCache()
    return mutate((d, at) => engine.resubmit(d, user, docId, input, at))
  },

  signDocument: async (user: User, documentId: string, input: Parameters<typeof engine.signDocument>[3]) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      await requestJson(`/api/documents/${encodeURIComponent(documentId)}/signatures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signature: input.image,
          placement: input.placement ?? undefined,
        }),
      })
      const refreshed = await fetchDocumentById(documentId).catch(() => null)
      if (refreshed) {
        await mutate((draft) => {
          const idx = draft.documents.findIndex((d) => d.id === refreshed.id)
          if (idx === -1) draft.documents.unshift(refreshed)
          else draft.documents[idx] = { ...draft.documents[idx], ...refreshed }
          return refreshed
        }, true)
        return refreshed
      }
    }
    return mutate((draft, at) => engine.signDocument(draft, user, documentId, input, at), true)
  },

  checkRequirements: async (
    user: User,
    docId: string,
    input: {
      decision?: 'complete' | 'return' | 'reject'
      missing: string[]
      reasons: string
      signatureMethod?: 'wet' | 'electronic'
      signatureImage?: string
    },
  ) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      const payload = await requestJson<{ document?: SupabaseDocumentRequest }>(
        `/api/documents/${encodeURIComponent(docId)}/check`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision: input.decision ?? 'complete',
            remarks: input.reasons,
            missing: input.missing,
            signatureMethod: input.signatureMethod,
            signatureImage: input.signatureImage,
          }),
        },
      )
      if (!payload.document?.document_id) {
        throw new FriendlyError('The server did not confirm the verification decision.')
      }
      const mapped = mapSupabaseToDocRecord(payload.document)
      return mutate((d) => {
        const idx = d.documents.findIndex((item) => item.id === mapped.id)
        if (idx === -1) d.documents.unshift(mapped)
        else d.documents[idx] = { ...d.documents[idx], ...mapped }
        return mapped
      }, true)
    }
    return mutate((d, at) => engine.checkRequirements(d, user, docId, input, at))
  },

  recordReview: async (
    user: User,
    docId: string,
    input: {
      kind: engine.ReviewKind
      remarks: string
      targetOffice?: OfficeId
      signatureMethod?: 'wet' | 'electronic'
      signatureImage?: string
    },
  ) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      const BACKEND_OFFICE_NAME: Record<OfficeId, string> = {
        secretary: 'College Secretary',
        chairperson: 'Department Chairperson',
        ids_principal: 'IDS Principal',
        dean: 'College Dean',
        ovcaa: 'OVCAA',
        vcaf: 'VCAF',
        ovcsas: 'OVCSAS',
        chancellor: 'Office of the Chancellor',
      }
      const endpoint =
        input.kind === 'approve'
          ? `/api/documents/${encodeURIComponent(docId)}/approve`
          : input.kind === 'defer'
          ? `/api/documents/${encodeURIComponent(docId)}/defer`
          : `/api/documents/${encodeURIComponent(docId)}/review`
      const payload = await requestJson<{ document?: SupabaseDocumentRequest }>(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: input.kind,
            remarks: input.remarks,
            ...(input.kind === 'defer' ? { reason: input.remarks } : {}),
            ...(input.targetOffice ? { nextOfficeName: BACKEND_OFFICE_NAME[input.targetOffice] } : {}),
            ...(input.signatureMethod ? { signatureMethod: input.signatureMethod } : {}),
            ...(input.signatureMethod === 'electronic' && input.signatureImage
              ? { signature: input.signatureImage }
              : {}),
          }),
        },
      )
      if (!payload.document?.document_id) {
        throw new FriendlyError('The server did not confirm the review decision.')
      }
      const refreshed = (await fetchDocumentById(docId).catch(() => null)) ?? mapSupabaseToDocRecord(payload.document)
      return mutate((d) => {
        const idx = d.documents.findIndex((item) => item.id === refreshed.id)
        if (idx === -1) d.documents.unshift(refreshed)
        else d.documents[idx] = { ...d.documents[idx], ...refreshed }
        return refreshed
      }, true)
    }
    return mutate((d, at) => engine.recordReview(d, user, docId, input, at))
  },

  reopenDocument: async (
    user: User,
    docId: string,
    input: { reason?: string; targetOffice?: OfficeId } = {},
  ) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      const BACKEND_OFFICE_NAME: Record<OfficeId, string> = {
        secretary: 'College Secretary',
        chairperson: 'Department Chairperson',
        ids_principal: 'IDS Principal',
        dean: 'College Dean',
        ovcaa: 'OVCAA',
        vcaf: 'VCAF',
        ovcsas: 'OVCSAS',
        chancellor: 'Office of the Chancellor',
      }
      const payload = await requestJson<{ document?: SupabaseDocumentRequest }>(
        `/api/documents/${encodeURIComponent(docId)}/reopen`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reason: input.reason ?? '',
            remarks: input.reason ?? '',
            ...(input.targetOffice ? { nextOfficeName: BACKEND_OFFICE_NAME[input.targetOffice] } : {}),
          }),
        },
      )
      if (!payload.document?.document_id) {
        throw new FriendlyError('The server did not confirm resuming the document.')
      }
      const refreshed = (await fetchDocumentById(docId).catch(() => null)) ?? mapSupabaseToDocRecord(payload.document)
      return mutate((d) => {
        const idx = d.documents.findIndex((item) => item.id === refreshed.id)
        if (idx === -1) d.documents.unshift(refreshed)
        else d.documents[idx] = { ...d.documents[idx], ...refreshed }
        return refreshed
      }, true)
    }
    return mutate((d, at) => engine.reopenDocument(d, user, docId, input, at))
  },

  sendToExternal: (
    user: User,
    docId: string,
    input: {
      office: ExternalOfficeId
      transferDate?: string
      handedBy: string
      referenceNumber?: string
      remarks: string
    },
  ) => {
    invalidateSupabaseDocumentsCache()
    return mutate((d, at) => engine.sendToExternal(d, user, docId, input, at))
  },

  recordExternalReturn: (
    user: User,
    docId: string,
    input: {
      returnDate?: string
      outcome?: ExternalReturnOutcome
      remarks: string
    },
  ) => {
    invalidateSupabaseDocumentsCache()
    return mutate((d, at) => engine.recordExternalReturn(d, user, docId, input, at))
  },

  markReady: async (
    user: User,
    docId: string,
    input?: { signatureMethod?: 'wet' | 'electronic'; signatureImage?: string },
  ) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      const payload = await requestJson<{ document?: SupabaseDocumentRequest }>(
        `/api/documents/${encodeURIComponent(docId)}/ready`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signatureMethod: input?.signatureMethod,
            signatureImage: input?.signatureImage,
          }),
        },
      )
      if (payload.document?.document_id) {
        const mapped = mapSupabaseToDocRecord(payload.document)
        return mutate((d) => {
          const idx = d.documents.findIndex((item) => item.id === mapped.id)
          if (idx === -1) d.documents.unshift(mapped)
          else d.documents[idx] = { ...d.documents[idx], ...mapped }
          return mapped
        }, true)
      }
    }
    return mutate((d, at) => engine.markReady(d, user, docId, at))
  },

  recordRelease: async (
    user: User,
    docId: string,
    input: {
      receivedBy: string
      signedFile?: engine.NewFile
      signatureMethod?: 'wet' | 'electronic'
      signatureImage?: string
    },
  ) => {
    invalidateSupabaseDocumentsCache()
    if (API_BASE_URL) {
      const payload = await requestJson<{ document?: SupabaseDocumentRequest }>(
        `/api/documents/${encodeURIComponent(docId)}/release`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            receivedBy: input.receivedBy,
            signatureMethod: input.signatureMethod,
            signatureImage: input.signatureImage,
          }),
        },
      )
      if (payload.document?.document_id) {
        const mapped = mapSupabaseToDocRecord(payload.document)
        return mutate((d) => {
          const idx = d.documents.findIndex((item) => item.id === mapped.id)
          if (idx === -1) d.documents.unshift(mapped)
          else d.documents[idx] = { ...d.documents[idx], ...mapped }
          return mapped
        }, true)
      }
    }
    return mutate((d, at) => engine.recordRelease(d, user, docId, input, at))
  },

  postNotice: (
    user: User,
    input: {
      kind: 'notice' | 'minutes'
      category?: string
      title: string
      summary: string
      fileName: string
      status?: NoticeStatus
      targetAudience?: NoticeAudience
      targetUserIds?: string[]
      targetUserNames?: string[]
      publishDate?: string
      expiryDate?: string
      content?: string
      files?: File[]
    },
  ) => {
    const { files = [], ...noticeInput } = input
    if (API_BASE_URL) {
      let body: BodyInit
      let headers: HeadersInit | undefined
      if (files.length > 0) {
        const form = new FormData()
        form.append('kind', noticeInput.kind)
        if (noticeInput.category) form.append('category', noticeInput.category)
        form.append('status', noticeInput.status ?? 'published')
        form.append('targetAudience', noticeInput.targetAudience ?? 'all')
        if (noticeInput.targetUserIds && noticeInput.targetUserIds.length > 0) {
          form.append('targetUserIds', JSON.stringify(noticeInput.targetUserIds))
        }
        form.append('publishDate', noticeInput.publishDate ?? '')
        if (noticeInput.expiryDate) form.append('expiryDate', noticeInput.expiryDate)
        form.append('title', noticeInput.title)
        form.append('summary', noticeInput.summary)
        if (noticeInput.content) form.append('content', noticeInput.content)
        form.append('fileName', noticeInput.fileName)
        files.forEach((file) => form.append('files', file, file.name))
        body = form
      } else {
        body = JSON.stringify(noticeInput)
        headers = { 'Content-Type': 'application/json' }
      }
      return requestJson<{ notice?: Notice }>('/api/notices', { method: 'POST', headers, body }).then((payload) => {
        if (!payload.notice) throw new FriendlyError('The server did not confirm the announcement.')
        return mutate((d) => {
          d.notices = d.notices.filter((notice) => notice.id !== payload.notice!.id)
          d.notices.unshift(payload.notice!)
          return payload.notice!
        }, true)
      })
    }
    if (files.length > 0) {
      throw new FriendlyError('Connect the backend to upload announcement attachments.')
    }
    return mutate((d, at) => engine.postNotice(d, user, noticeInput, at))
  },

  refreshNotices: async () => {
    if (!API_BASE_URL) return
    const payload = await requestJson<{ notices?: Notice[] }>('/api/notices?limit=200')
    await mutate((d) => {
      d.notices = Array.isArray(payload.notices) ? payload.notices : []
    })
  },

  updateNotice: (
    user: User,
    id: string,
    input: {
      kind: 'notice' | 'minutes'
      category?: string
      title: string
      summary: string
      fileName: string
      status?: NoticeStatus
      targetAudience?: NoticeAudience
      targetUserIds?: string[]
      targetUserNames?: string[]
      publishDate?: string
      expiryDate?: string
      content?: string
    },
  ) => {
    if (API_BASE_URL) {
      return requestJson<{ notice?: Notice }>(`/api/notices/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }).then((payload) => {
        if (!payload.notice) throw new FriendlyError('The server did not confirm the announcement update.')
        return mutate((d) => {
          d.notices = d.notices.map((notice) => notice.id === id ? payload.notice! : notice)
          return payload.notice!
        }, true)
      })
    }
    return mutate((d) => engine.updateNotice(d, user, id, input))
  },

  publishNotice: (user: User, id: string) => {
    if (API_BASE_URL) {
      return requestJson<{ notice?: Notice }>(`/api/notices/${encodeURIComponent(id)}/publish`, { method: 'POST' }).then((payload) => {
        if (!payload.notice) throw new FriendlyError('The server did not confirm the announcement publication.')
        return mutate((d) => {
          d.notices = d.notices.map((notice) => notice.id === id ? payload.notice! : notice)
          return payload.notice!
        }, true)
      })
    }
    return mutate((d, at) => engine.publishDraftNotice(d, user, id, at))
  },

  deleteNotice: (user: User, id: string) => {
    if (API_BASE_URL) {
      return requestJson<{ notice?: Notice }>(`/api/notices/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(() =>
        mutate((d) => {
          d.notices = d.notices.filter((notice) => notice.id !== id)
        }, true),
      )
    }
    return mutate((d) => engine.deleteNotice(d, user, id))
  },

  refreshNotifications: async (user: User) => {
    if (!API_BASE_URL) return
    const payload = await requestJson<{ notifications?: Array<Record<string, unknown>> }>('/api/notifications?limit=50')
    const mapped = (payload.notifications ?? []).map((raw): NotificationLog => {
      const notificationType = String(raw.notification_type ?? raw.notificationType ?? '').toLowerCase()
      const deliveryMethod = String(raw.delivery_method ?? raw.deliveryMethod ?? '').toLowerCase()
      const read = Boolean(raw.is_read ?? raw.isRead)
      const status = String(raw.status ?? '').toLowerCase()
      let kind: NotificationKind = 'update'
      if (notificationType.includes('notice') || notificationType.includes('announcement')) kind = 'notice'
      else if (notificationType.includes('return')) kind = 'returned'
      else if (notificationType.includes('reject')) kind = 'rejected'
      else if (notificationType.includes('ready') || notificationType.includes('release')) kind = 'ready'
      else if (notificationType.includes('reminder')) kind = 'reminder'
      else if (notificationType.includes('submit')) kind = 'submitted'
      return {
        id: String(raw.notification_id ?? raw.id ?? ''),
        kind,
        recipientId: user.id,
        recipientLabel: user.name,
        recipientEmail: user.email,
        docId: raw.document_id == null ? undefined : String(raw.document_id),
        subject: String(raw.title ?? 'DocuFlow notification'),
        body: String(raw.message ?? ''),
        at: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
        result: status === 'failed' ? 'failed' : 'sent',
        readBy: read ? [user.id] : [],
        channels: (deliveryMethod === 'email' ? ['email'] : deliveryMethod === 'both' ? ['email', 'in_system'] : ['in_system']) as NotificationLog['channels'],
      }
    }).filter((notification) => notification.id)
    await mutate((d) => {
      d.notifications = [
        ...d.notifications.filter((notification) => notification.recipientId !== user.id),
        ...mapped,
      ]
    })
  },

  markNotificationsRead: (user: User, ids: string[]) => {
    const markLocalRead = () => mutate((d) => {
      for (const n of d.notifications) if (ids.includes(n.id) && !n.readBy.includes(user.id)) n.readBy.push(user.id)
    })
    if (!API_BASE_URL || ids.length === 0) return markLocalRead()
    return Promise.all(ids.map((id) => requestJson(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' })))
      .then(markLocalRead)
  },

  markNoticeRead: (user: User, id: string) => {
    const markLocalRead = () => mutate((d) => {
      const notice = d.notices.find((item) => item.id === id)
      if (notice && !notice.readBy.includes(user.id)) notice.readBy.push(user.id)
      for (const notification of d.notifications) {
        if (notification.noticeId === id && !notification.readBy.includes(user.id)) notification.readBy.push(user.id)
      }
    })
    if (API_BASE_URL) {
      return requestJson(`/api/notices/${encodeURIComponent(id)}/read`, { method: 'POST' }).then(markLocalRead)
    }
    return markLocalRead()
  },

  retryNotification: (user: User, id: string) => mutate((d) => engine.retryNotification(d, user, id)),

  /** REQ-NOT-7: Toggle hybrid notification preferences (email, in-system, or both). */
  updateNotificationPreference: (user: User, preference: NotificationPreference) => {
    invalidateSyncCache('accountManagement')
    return mutate((d) => {
      const u = d.users.find((x) => x.id === user.id)
      if (!u) throw new FriendlyError('Account not found.')
      u.notificationPreference = preference
      return u
    })
  },

  /** Save or remove the signed-in user's profile picture and sync to backend/Supabase. */
  updateProfilePicture: async (user: User, avatarUrl: string | null) => {
    await syncUserAvatar(user.id, avatarUrl)
    const updated = await mutate((d) => {
      const u = d.users.find((x) => x.id === user.id)
      if (!u) throw new FriendlyError('Account not found.')
      if (avatarUrl) {
        u.avatarUrl = avatarUrl
      } else {
        delete u.avatarUrl
      }
      return u
    }, true)
    invalidateSyncCache('accountManagement', 'directory')
    return updated
  },

  /** Save or remove an approver's or faculty member's electronic signature and sync to backend/Supabase. */
  updateUserSignature: async (user: User, signatureImage: string | null) => {
    await syncUserSignature(user.id, signatureImage)
    const updated = await mutate((d) => {
      const u = d.users.find((x) => x.id === user.id)
      if (!u) throw new FriendlyError('Account not found.')
      if (signatureImage) {
        u.signatureImage = signatureImage
      } else {
        delete u.signatureImage
      }
      return u
    }, true)
    invalidateSyncCache('accountManagement', 'directory')
    return updated
  },

  /** REQ-AUTH-3: Create or edit user account and assign role. */
  async refreshAccountManagement(force = false) {
    return runDedupedSync('accountManagement', force, async (isCurrent) => {
      type ApiUser = User & { created_at?: string; account_status?: string; is_whitelisted?: boolean }
      const [directory, whitelist, pending] = await Promise.all([
        requestJson<{ users: ApiUser[] }>('/api/auth/users'),
        requestJson<{ whitelist: ApiUser[] }>('/api/auth/whitelist'),
        requestJson<{ pendingRegistrations: ApiUser[] }>('/api/auth/pending'),
      ])
      if (!isCurrent()) return
      const removed = loadRemovedUsers()
      await mutateIfChanged(
        (state) => ({
          users: state.users,
          whitelist: state.whitelist,
          pendingRegistrations: state.pendingRegistrations,
        }),
        (draft) => {
          const prevPending = draft.pendingRegistrations
          const prevUsersById = new Map(draft.users.map((u) => [u.id, u]))
          const prevUsersByEmail = new Map(draft.users.map((u) => [u.email.toLowerCase(), u]))
          const prevWhitelistByEmail = new Map(draft.whitelist.map((w) => [w.email.toLowerCase(), w]))
          const prevPendingById = new Map(prevPending.map((p) => [p.id, p]))
          const prevPendingByEmail = new Map(prevPending.map((p) => [p.email.toLowerCase(), p]))

          const pendingByEmail = new Map<string, ApiUser>()
          for (const item of pending.pendingRegistrations) {
            if (!isUserRemoved(item.id, item.email, removed)) {
              pendingByEmail.set(item.email.toLowerCase(), item)
            }
          }
          for (const item of directory.users) {
            if (
              item.account_status === 'Pending_Verification' &&
              !item.is_whitelisted &&
              !isUserRemoved(item.id, item.email, removed) &&
              !pendingByEmail.has(item.email.toLowerCase())
            ) {
              pendingByEmail.set(item.email.toLowerCase(), item)
            }
          }
          const pendingList = Array.from(pendingByEmail.values())
          const pendingIds = new Set(pendingList.map((item) => item.id))
          const pendingEmails = new Set(pendingList.map((item) => item.email.toLowerCase()))
          const directoryEmails = new Set(directory.users.map((item) => item.email.toLowerCase()))

          const directoryUsers = directory.users.filter((user) => {
            const emailLower = user.email.toLowerCase()
            if (isUserRemoved(user.id, user.email, removed)) return false
            if (pendingIds.has(user.id) || pendingEmails.has(emailLower)) return false
            if (user.account_status === 'Pending_Verification') return false
            return true
          })

          const cachedUsers = draft.users.filter(
            (user) =>
              /^u-\d+$/.test(user.id) &&
              !isUserRemoved(user.id, user.email, removed) &&
              !pendingEmails.has(user.email.toLowerCase()) &&
              !directoryEmails.has(user.email.toLowerCase()),
          )
          draft.users = [...cachedUsers, ...directoryUsers.map((user) => {
            const emailLower = user.email.toLowerCase()
            const cached = prevUsersById.get(user.id) ?? prevUsersByEmail.get(emailLower)
            const whitelistEntry = prevWhitelistByEmail.get(emailLower)
            const pendingEntry = prevPendingByEmail.get(emailLower)
            const resolvedId = user.idNumber || cached?.idNumber || whitelistEntry?.idNumber || pendingEntry?.idNumber || getRememberedIdNumber(user.email)
            if (resolvedId) rememberUserIdNumber(user.email, resolvedId, true)
            return {
              ...cached,
              ...user,
              idNumber: resolvedId,
            }
          })]

          const nextUsersByEmail = new Map(draft.users.map((u) => [u.email.toLowerCase(), u]))
          const visibleWhitelist = whitelist.whitelist.filter((user) => !isUserRemoved(user.id, user.email, removed))
          const visibleWhitelistEmails = new Set(visibleWhitelist.map((item) => item.email.toLowerCase()))
          const cachedWhitelist = draft.whitelist.filter(
            (entry) =>
              /^wl-\d+$/.test(entry.id) &&
              !isUserRemoved(entry.id, entry.email, removed) &&
              !visibleWhitelistEmails.has(entry.email.toLowerCase()),
          )
          draft.whitelist = [...cachedWhitelist, ...visibleWhitelist.map((user): WhitelistEntry => {
            const emailLower = user.email.toLowerCase()
            const cached = prevWhitelistByEmail.get(emailLower)
            const matchedUser = nextUsersByEmail.get(emailLower)
            const resolvedId = user.idNumber || cached?.idNumber || matchedUser?.idNumber || getRememberedIdNumber(user.email) || ''
            if (resolvedId) rememberUserIdNumber(user.email, resolvedId, true)
            return {
              id: user.id, idNumber: resolvedId, name: user.name, email: user.email,
              role: user.role as WhitelistEntry['role'], department: user.department, origin: user.origin,
              term: cached?.term ?? '', status: user.active ? 'activated' : 'pre_registered',
              importedAt: cached?.importedAt || user.created_at || '', importedBy: cached?.importedBy ?? '',
            }
          })]

          const cachedPending = prevPending.filter(
            (entry) =>
              /^pr-\d+$/.test(entry.id) &&
              !isUserRemoved(entry.id, entry.email, removed) &&
              !directoryEmails.has(entry.email.toLowerCase()),
          )
          draft.pendingRegistrations = [...cachedPending, ...pendingList.map((user) => {
            const emailLower = user.email.toLowerCase()
            const cached = prevPendingById.get(user.id) ?? prevPendingByEmail.get(emailLower)
            const resolvedId = user.idNumber || cached?.idNumber || getRememberedIdNumber(user.email)
            if (resolvedId) rememberUserIdNumber(user.email, resolvedId, true)
            return {
              id: user.id, idNumber: resolvedId, name: user.name, email: user.email, requestedRole: user.role, department: user.department,
              origin: user.origin, submittedAt: user.created_at ?? '', status: 'pending' as const,
            }
          })]
          flushIdNumberCache()
        },
      )
      if (isCurrent()) {
        syncLastFetchedAt.directory = Date.now()
      }
    })
  },

  async saveUserAccount(_actor: User, input: {
    id?: string
    idNumber?: string
    name: string
    email: string
    password?: string
    role: Role
    origin?: Origin
    department: string
    position: string
    notificationPreference?: NotificationPreference
  }) {
    const existing = db.users.find((user) => user.id === input.id)
    if (existing && existing.email !== input.email) throw new FriendlyError('An existing university email cannot be changed here.')
    const cleanIdNumber = input.idNumber?.trim() || undefined
    const payload = {
      ...input,
      idNumber: cleanIdNumber,
      active: existing?.active ?? true,
      ...(input.password ? { password: input.password } : {}),
    }
    if (!input.password) delete payload.password
    const result = await postJson<{ user: User }>('/api/auth/users', payload)
    unmarkUserRemoved(result.user.id, result.user.email)
    const resolvedId = cleanIdNumber || result.user.idNumber || existing?.idNumber
    if (resolvedId) rememberUserIdNumber(input.email, resolvedId)
    await mutate((draft) => {
      const index = draft.users.findIndex((user) => user.id === result.user.id)
      const user = { ...result.user, idNumber: resolvedId, position: input.position, notificationPreference: input.notificationPreference }
      if (index < 0) draft.users.push(user)
      else draft.users[index] = user
      if (resolvedId) {
        const emailLower = input.email.toLowerCase()
        draft.whitelist = draft.whitelist.map((entry) =>
          entry.email.toLowerCase() === emailLower ? { ...entry, idNumber: resolvedId } : entry,
        )
      }
    })
    invalidateSyncCache('accountManagement', 'directory', 'facultyDirectory')
    return { ...result.user, idNumber: resolvedId }
  },

  async setUserActive(actor: User, userId: string, active: boolean) {
    if (actor.id === userId) throw new FriendlyError('You can’t deactivate your own account.')
    const user = db.users.find((item) => item.id === userId)
    if (!user) throw new FriendlyError('Account not found.')
    const saved = await postJson<{ user: User }>('/api/auth/users', { ...user, active })
    await mutate((draft) => {
      draft.users = draft.users.map((item) =>
        item.id === userId ? { ...item, ...saved.user, idNumber: saved.user.idNumber || item.idNumber } : item,
      )
    })
    invalidateSyncCache('accountManagement', 'directory', 'facultyDirectory')
  },

  async removeUserAccount(actor: User, userId: string) {
    if (actor.id === userId) throw new FriendlyError('You can’t remove your own account.')
    const user = db.users.find((item) => item.id === userId)
    if (!user) throw new FriendlyError('Account not found.')

    let deletedOnServer = false
    try {
      const res = await apiFetch('/api/auth/users/' + encodeURIComponent(userId), { method: 'DELETE' })
      if (res.ok) {
        deletedOnServer = true
      } else if (res.status !== 404 && res.status !== 405) {
        const payload = await res.json().catch(() => null)
        if (typeof payload?.error === 'string' && res.status < 500) {
          throw new FriendlyError(payload.error)
        }
      }
    } catch (err) {
      if (err instanceof FriendlyError) throw err
    }

    if (!deletedOnServer) {
      await postJson<{ user: User }>('/api/auth/users', {
        ...user,
        active: false,
        accountStatus: 'Inactive',
        isWhitelisted: false,
      })
      markUserRemoved(user.id)
    }

    forgetUserIdNumber(user.email)

    const emailLower = user.email.toLowerCase()
    await mutate((draft) => {
      draft.users = draft.users.filter((item) => item.id !== userId && item.email.toLowerCase() !== emailLower)
      draft.whitelist = draft.whitelist.filter((item) => item.id !== userId && item.email.toLowerCase() !== emailLower)
      draft.pendingRegistrations = draft.pendingRegistrations.filter(
        (item) => item.id !== userId && item.email.toLowerCase() !== emailLower,
      )
      draft.faculty = draft.faculty.filter((item) => item.id !== userId && item.userId !== userId)
    })
    invalidateSyncCache('accountManagement', 'directory', 'facultyDirectory')
  },

  async importWhitelist(actor: User, entries: Omit<WhitelistEntry, 'id' | 'status' | 'term' | 'importedAt' | 'importedBy'>[], term: string) {
    if (!term.trim()) throw new FriendlyError('Specify the academic term for this masterlist.')
    const result = await postJson<{ entries: User[] }>('/api/auth/whitelist/import', { entries, term })
    const summary = await mutate((draft, at) => {
      let added = 0
      let updated = 0
      for (const user of result.entries) {
        unmarkUserRemoved(user.id, user.email)
        const input = entries.find((item) => item.email.toLowerCase() === user.email.toLowerCase())
        const resolvedId = input?.idNumber?.trim() || user.idNumber || ''
        if (resolvedId) rememberUserIdNumber(user.email, resolvedId, true)
        const index = draft.whitelist.findIndex((item) => item.email.toLowerCase() === user.email.toLowerCase())
        const entry: WhitelistEntry = {
          id: user.id, idNumber: resolvedId, name: user.name, email: user.email, role: user.role as WhitelistEntry['role'],
          department: user.department, origin: user.origin, term, status: user.active ? 'activated' : 'pre_registered',
          importedAt: at, importedBy: actor.name,
        }
        if (index === -1) { draft.whitelist.push(entry); added++ }
        else { draft.whitelist[index] = entry; updated++ }
      }
      flushIdNumberCache()
      return { added, updated, total: result.entries.length }
    })
    invalidateSyncCache('accountManagement', 'directory')
    return summary
  },

  async deleteWhitelistEntry(_actor: User, entryId: string) {
    await requestJson('/api/auth/whitelist/' + encodeURIComponent(entryId), { method: 'DELETE' })
    await mutate((draft) => { draft.whitelist = draft.whitelist.filter((item) => item.id !== entryId) })
    invalidateSyncCache('accountManagement')
  },

  async approvePendingRegistration(_actor: User, id: string, overrides?: { role?: Role; department?: string; origin?: Origin; idNumber?: string }) {
    const pendingItem = db.pendingRegistrations.find((item) => item.id === id)
    const carriedId = overrides?.idNumber?.trim() || pendingItem?.idNumber || (pendingItem ? getRememberedIdNumber(pendingItem.email) : undefined)
    const result = await postJson<{ user: User }>('/api/auth/pending/' + encodeURIComponent(id) + '/approve', {
      ...(overrides ?? {}),
      ...(carriedId ? { idNumber: carriedId } : {}),
    })
    const resolvedId = result.user.idNumber || carriedId
    if (resolvedId) rememberUserIdNumber(result.user.email, resolvedId)
    unmarkUserRemoved(result.user.id, result.user.email)
    const mergedUser = { ...result.user, idNumber: resolvedId }
    await mutate((draft) => {
      draft.pendingRegistrations = draft.pendingRegistrations.filter((item) => item.id !== id)
      draft.users = [...draft.users.filter((user) => user.id !== mergedUser.id), mergedUser]
    })
    invalidateSyncCache('accountManagement', 'directory', 'facultyDirectory')
    return mergedUser
  },

  async rejectPendingRegistration(_actor: User, id: string, reason: string) {
    const pendingItem = db.pendingRegistrations.find((item) => item.id === id)
    await postJson('/api/auth/pending/' + encodeURIComponent(id) + '/reject', { reason })
    await mutate((draft) => {
      draft.pendingRegistrations = draft.pendingRegistrations.filter((item) => item.id !== id)
      if (pendingItem) {
        const emailLower = pendingItem.email.toLowerCase()
        draft.users = draft.users.filter((item) => item.id !== id && item.email.toLowerCase() !== emailLower)
      }
    })
    invalidateSyncCache('accountManagement', 'directory')
  },

  async registerUser(input: {
    name: string
    email: string
    password: string
    confirmPassword?: string
    idNumber: string
    requestedRole: Role
    department: string
    origin?: Origin
  }) {
    const result = await postJson<{ status: 'pending' | 'approved' | 'verified' | 'activated'; verified?: boolean; message: string }>('/api/auth/register', input)
    unmarkUserRemoved(undefined, input.email)
    if (input.idNumber?.trim()) {
      rememberUserIdNumber(input.email, input.idNumber)
    }
    invalidateSyncCache('accountManagement', 'directory')
    return result
  },

  updateProcessingDays: (actor: User, typeId: string, days: [number, number]) => {
    invalidateSyncCache('documentCatalog')
    return mutate((d) => {
      if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary can change document settings.')
      if (!(days[0] >= 1 && days[1] >= days[0] && days[1] <= 60))
        throw new FriendlyError('Please enter working days between 1 and 60, with the shortest time first.')
      const t = d.documentTypes.find((x) => x.id === typeId)
      if (t) t.processingDays = days
    })
  },

  /** Sync latest document folders/types from backend API (silently falls back to cached store if offline). */
  refreshDocumentCatalog: async (force = false) => {
    try {
      await syncDocumentCatalog(force)
    } catch {
      // Offline/local mode — keep using cached browser store
    }
  },

  /** Load shared document requests from the backend into this browser's view store. */
  refreshDocuments: async (user: User) => {
    invalidateSupabaseDocumentsCache()
    const documents = await fetchRequesterDocumentRequests(user)
    await mutateIfChanged(
      (state) => state.documents,
      (draft) => {
        const merged = new Map(draft.documents.map((document) => [document.id, document]))
        for (const document of documents) merged.set(document.id, document)
        draft.documents = [...merged.values()]
      },
    )
  },

  /** Hydrate a single document (with full attachments, history, and signatures) from the backend. */
  refreshDocumentById: async (docId: string) => {
    const document = await fetchDocumentById(docId)
    if (!document) return null
    await mutateIfChanged(
      (state) => state.documents,
      (draft) => {
        const idx = draft.documents.findIndex((item) => item.id === document.id)
        if (idx === -1) draft.documents.unshift(document)
        else draft.documents[idx] = { ...draft.documents[idx], ...document }
      },
    )
    return document
  },

  /** REQ-REQT-1, REQ-REQT-10, REQ-ROUTE-1: Save document type checklist, template, and CESS/IDS routes. */
  saveDocumentType: async (actor: User, docType: DocumentType) => {
    if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary (System Admin) can edit document types.')
    if (!docType.name.trim()) throw new FriendlyError('Please enter a name for the document type.')
    if (docType.requirements.length === 0 && !isCustomDocumentType(docType.id))
      throw new FriendlyError('Please include at least one required form or attachment in the checklist.')

    const normalizedInput: DocumentType = {
      ...docType,
      name: docType.name.trim(),
      summary: docType.summary.trim(),
      templateName: docType.templateName?.trim() || undefined,
      requirements: docType.requirements.map((r) => ({
        ...r,
        label: r.label.trim(),
        source: r.source?.trim() || undefined,
        why: r.why?.trim() || undefined,
        formName: r.formName?.trim() || undefined,
      })),
    }

    // Attempt backend persistence so authorized requesters across sessions see the folder and downloads
    let syncedFromServer: DocumentType | null = null
    const isExistingBackendId = /^\d+$/.test(normalizedInput.id)
    try {
      if (isExistingBackendId) {
        const res = await requestJson<{ documentType?: CatalogType }>(
          `/api/document-types/${encodeURIComponent(normalizedInput.id)}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: normalizedInput.name,
              origin: normalizedInput.unit || 'CESS',
              audience: normalizedInput.audience,
              target_audience: normalizedInput.audience,
              configured_audience: normalizedInput.audience,
              summary: normalizedInput.summary,
              standard_processing_days: normalizedInput.processingDays[0] || 3,
              cess_route: normalizedInput.cessRoute,
              ids_route: normalizedInput.idsRoute,
              routing_steps: normalizedInput.unit === 'IDS' ? normalizedInput.idsRoute : normalizedInput.cessRoute,
              template_url: normalizedInput.templateUrl || null,
              template_name: normalizedInput.templateName || null,
            }),
          },
        )
        if (res?.documentType) {
          syncedFromServer = {
            ...normalizedInput,
            ...mapCatalogType(res.documentType, normalizedInput),
            audience: normalizedInput.audience,
            requirements: normalizedInput.requirements,
            cessRoute: normalizedInput.cessRoute,
            idsRoute: normalizedInput.idsRoute,
            higherApproval: normalizedInput.higherApproval,
            processingDays: normalizedInput.processingDays,
            documentNumberRequired: normalizedInput.documentNumberRequired,
          }
        }
      } else if (!isCustomDocumentType(normalizedInput.id)) {
        const res = await postJson<{ documentType?: CatalogType }>('/api/document-types', {
          name: normalizedInput.name,
          origin: normalizedInput.unit || 'CESS',
          audience: normalizedInput.audience,
          target_audience: normalizedInput.audience,
          configured_audience: normalizedInput.audience,
          summary: normalizedInput.summary,
          standard_processing_days: normalizedInput.processingDays[0] || 3,
          cess_route: normalizedInput.cessRoute,
          ids_route: normalizedInput.idsRoute,
          routing_steps: normalizedInput.unit === 'IDS' ? normalizedInput.idsRoute : normalizedInput.cessRoute,
          template_url: normalizedInput.templateUrl || null,
          template_name: normalizedInput.templateName || null,
          requirements: normalizedInput.requirements.map((r) => ({
            form_name: r.label,
            is_required: r.required,
            source_office: r.source || 'Not specified',
            template_url: r.formUrl || null,
            form_file_name: r.formName || null,
          })),
        })
        if (res?.documentType) {
          syncedFromServer = {
            ...normalizedInput,
            ...mapCatalogType(res.documentType, normalizedInput),
            audience: normalizedInput.audience,
            cessRoute: normalizedInput.cessRoute,
            idsRoute: normalizedInput.idsRoute,
            higherApproval: normalizedInput.higherApproval,
            processingDays: normalizedInput.processingDays,
            documentNumberRequired: normalizedInput.documentNumberRequired,
          }
        }
      }
    } catch {
      // Offline/local fallback: continue saving to browser store
    }

    invalidateSyncCache('documentCatalog')
    return mutate((d) => {
      const finalRecord: DocumentType = syncedFromServer ?? {
        ...normalizedInput,
        id: normalizedInput.id || engine.nextId(d, 'dt-'),
      }
      const idx = d.documentTypes.findIndex((t) => t.id === finalRecord.id || (docType.id && t.id === docType.id))
      if (idx >= 0) {
        d.documentTypes[idx] = finalRecord
      } else {
        d.documentTypes.push(finalRecord)
      }
      return finalRecord
    }, true)
  },

  /** Archive all active documents inside one or more category folders or custom folders, filing each under the proper fiscal year. */
  archiveFolderDocuments: (
    actor: User,
    payload: {
      typeIds?: string[]
      folderIds?: string[]
      origin?: Origin
      fiscalYearMode?: 'auto' | 'current'
    },
  ) => {
    let archivedCount = 0
    let mismatchedCount = 0
    let archivedAt = ''
    const fiscalYears = new Set<string>()
    mutate((d, at) => {
      archivedAt = at
      if (actor.role !== 'secretary' && actor.role !== 'dean') {
        throw new FriendlyError('Only the College Secretary or Dean can archive folder records.')
      }
      const currentFY = fiscalYearForDate(at)
      const typeSet = new Set(payload.typeIds ?? [])
      const folderSet = new Set(payload.folderIds ?? [])
      for (const doc of d.documents) {
        if (doc.archived) continue
        const matchesType = typeSet.size > 0 && typeSet.has(doc.typeId) && (!payload.origin || (doc.origin ?? 'CESS') === payload.origin)
        const matchesFolder = folderSet.size > 0 && !!doc.folderId && folderSet.has(doc.folderId)
        if (matchesType || matchesFolder) {
          const docFY = docAcademicYear(doc)
          const matchesCurrent = docFY === currentFY
          if (!matchesCurrent) mismatchedCount++
          const targetFY = payload.fiscalYearMode === 'current' ? currentFY : docFY
          doc.academicYear = targetFY
          doc.archived = true
          doc.updatedAt = at
          fiscalYears.add(targetFY)
          archivedCount++
        }
      }
    }, true)
    const fyList = Array.from(fiscalYears).sort().reverse()
    if (archivedCount > 0) {
      invalidateSupabaseDocumentsCache()
      invalidateSyncCache('documentCatalog')
      void syncFolderArchive({
        typeIds: payload.typeIds,
        folderIds: payload.folderIds,
        origin: payload.origin,
        fiscalYears: fyList,
        fiscalYearMode: payload.fiscalYearMode ?? 'auto',
        archivedAt: archivedAt || new Date().toISOString(),
      })
    }
    return {
      count: archivedCount,
      mismatchedCount,
      fiscalYears: fyList,
    }
  },

  /** Remove one or more document category folders (DocumentTypes) both locally and on the backend DB. */
  removeDocumentTypeFolders: async (actor: User, typeIds: string[]) => {
    if (actor.role !== 'secretary') {
      throw new FriendlyError('Only the College Secretary (System Admin) can remove document folders.')
    }
    const targetIds = typeIds.filter((id) => !isCustomDocumentType(id))
    const failed: string[] = []
    for (const id of targetIds) {
      try {
        const res = await apiFetch(`/api/document-types/${encodeURIComponent(id)}`, { method: 'DELETE' })
        if (!res.ok && res.status !== 404) {
          const payload = await res.json().catch(() => null)
          failed.push(payload?.error ? `${id}: ${payload.error}` : `${id} (HTTP ${res.status})`)
        }
      } catch {
        failed.push(`${id} (network error)`)
      }
    }
    if (failed.length > 0) {
      throw new FriendlyError(`Could not remove folder(s) on server: ${failed.join(', ')}`)
    }
    let removedCount = 0
    mutate((d) => {
      const removeSet = new Set(targetIds)
      const before = d.documentTypes.length
      d.documentTypes = d.documentTypes.filter((t) => !removeSet.has(t.id))
      removedCount = before - d.documentTypes.length
    }, true)
    invalidateSyncCache('documentCatalog')
    try {
      await syncDocumentCatalog(true)
    } catch {
      // Keep local removal if follow-up refresh fails
    }
    return removedCount
  },

  /** Clear archived, released, or rejected documents from the Archive Vault. */
  clearArchiveDocuments: (actor: User, docIds?: string[]) => {
    let removedCount = 0
    mutate((d) => {
      if (actor.role !== 'secretary' && actor.role !== 'dean') {
        throw new FriendlyError('Only the College Secretary or Dean can clear the archive.')
      }
      const targetIds = docIds ? new Set(docIds) : null
      const before = d.documents.length
      d.documents = d.documents.filter((doc) => {
        const isArchivedItem = doc.archived || doc.status === 'rejected' || doc.status === 'released'
        if (!isArchivedItem) return true
        if (targetIds && !targetIds.has(doc.id)) return true
        return false
      })
      removedCount = before - d.documents.length
    }, true)
    invalidateSupabaseDocumentsCache()
    return removedCount
  },

  /** Remove a single archived document from the Archive Vault. */
  removeArchivedDocument: (actor: User, docId: string) => {
    mutate((d) => {
      if (actor.role !== 'secretary' && actor.role !== 'dean') {
        throw new FriendlyError('Only the College Secretary or Dean can remove archived records.')
      }
      d.documents = d.documents.filter((doc) => doc.id !== docId)
    }, true)
    invalidateSupabaseDocumentsCache()
  },

  /** REQ-EXT-1: Add, edit, or remove external offices. */
  saveExternalOffice: (actor: User, item: ExternalOfficeItem) =>
    mutate((d) => {
      if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary can edit external offices.')
      if (!item.label.trim() || !item.shortLabel.trim())
        throw new FriendlyError('Please enter both the full office name and short name.')
      const id = item.id || item.shortLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')
      const existing = d.externalOffices.find((o) => o.id === id)
      if (existing) {
        existing.label = item.label.trim()
        existing.shortLabel = item.shortLabel.trim()
      } else {
        d.externalOffices.push({ id, label: item.label.trim(), shortLabel: item.shortLabel.trim() })
      }
    }),

  deleteExternalOffice: (actor: User, id: string) =>
    mutate((d) => {
      if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary can edit external offices.')
      if (d.externalOffices.length <= 1) throw new FriendlyError('At least one external office must remain configured.')
      d.externalOffices = d.externalOffices.filter((o) => o.id !== id)
    }),

  /** REQ-INFO-3: Add, edit, or remove faculty and subjects in the directory roster (Secretary only). Preserves existing faculty syllabi. */
  saveFacultyEntry: (actor: User, entry: FacultyEntry) => {
    invalidateSyncCache('facultyDirectory')
    return mutate((d) => {
      if (actor.role !== 'secretary')
        throw new FriendlyError('Only the College Secretary can add or edit faculty records.')
      if (!entry.name.trim() || !entry.department.trim())
        throw new FriendlyError('Please enter the faculty member’s name and department.')
      const existing = d.faculty.find((f) => f.id === entry.id)
      const cleaned: FacultyEntry = {
        id: entry.id || engine.nextId(d, 'fac-'),
        userId: entry.userId || existing?.userId,
        name: entry.name.trim(),
        department: entry.department.trim(),
        subjects: entry.subjects
          .filter((s) => s.code.trim() || s.title.trim())
          .map((s) => {
            // Preserve existing syllabus if already uploaded by faculty
            const priorSub = existing?.subjects.find(
              (p) => p.code.trim().toLowerCase() === s.code.trim().toLowerCase(),
            )
            return {
              code: s.code.trim(),
              title: s.title.trim(),
              syllabusFile: priorSub?.syllabusFile || s.syllabusFile?.trim() || undefined,
            }
          }),
      }
      const idx = d.faculty.findIndex((f) => f.id === cleaned.id)
      if (idx >= 0) {
        d.faculty[idx] = cleaned
      } else {
        d.faculty.push(cleaned)
      }
      return cleaned
    })
  },

  deleteFacultyEntry: (actor: User, id: string) => {
    invalidateSyncCache('facultyDirectory')
    return mutate((d) => {
      if (actor.role !== 'secretary')
        throw new FriendlyError('Only the College Secretary can remove faculty records.')
      d.faculty = d.faculty.filter((f) => f.id !== id)
    })
  },

  /** College Secretary: Upload or replace official institutional course syllabus template and sync to server. */
  updateSyllabusTemplate: async (actor: User, template: SyllabusTemplate, file?: File) => {
    if (actor.role !== 'secretary')
      throw new FriendlyError('Only the College Secretary can upload or update the official syllabus template.')
    assertApiConfigured()
    if (!template.fileName.trim())
      throw new FriendlyError('Please provide a valid template file name.')
    const nextTemplate: SyllabusTemplate = {
      fileName: template.fileName.trim(),
      fileUrl: template.fileUrl,
      updatedAt: new Date().toISOString(),
      uploadedBy: template.uploadedBy || actor.name,
      fileSize: template.fileSize,
    }
    const form = file ? new FormData() : undefined
    if (file) {
      form!.append('templateFile', file)
      form!.append('fileName', nextTemplate.fileName)
      if (nextTemplate.fileSize) form!.append('fileSize', nextTemplate.fileSize)
    }
    const response = await apiFetch('/api/directory/template', {
      method: 'PUT',
      ...(form ? { body: form } : {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: nextTemplate.fileName,
          fileUrl: nextTemplate.fileUrl,
          fileSize: nextTemplate.fileSize,
        }),
      }),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || !payload?.template?.fileName) {
      throw new FriendlyError(typeof payload?.error === 'string'
        ? payload.error
        : 'The server did not confirm the template upload. Check that the backend is deployed and connected, then try again.')
    }
    const saved = payload?.template ?? {}
    const savedTemplate: SyllabusTemplate = {
      ...nextTemplate,
      ...saved,
      fileUrl: saved.fileUrl || saved.downloadUrl || nextTemplate.fileUrl,
      downloadUrl: saved.downloadUrl || saved.fileUrl || nextTemplate.downloadUrl,
      previewUrl: saved.previewUrl || nextTemplate.previewUrl,
      htmlPreviewUrl: saved.htmlPreviewUrl || nextTemplate.htmlPreviewUrl,
    }
    mutate((d) => {
      d.syllabusTemplate = savedTemplate
    }, true)
    invalidateSyncCache('syllabusTemplate')
    return savedTemplate
  },

  /** Fetch the latest official syllabus template from the backend so all faculty see updates. */
  refreshSyllabusTemplate: async (force = false) => {
    try {
      await runDedupedSync('syllabusTemplate', force, async (isCurrent) => {
        const res = await requestJson<{ template?: SyllabusTemplate | null }>('/api/directory/template')
        if (!res || !('template' in res)) {
          throw new Error('Official syllabus template response malformed.')
        }
        if (!isCurrent()) return
        await mutateIfChanged(
          (state) => state.syllabusTemplate,
          (d) => {
            d.syllabusTemplate = res.template?.fileName
              ? {
                  fileName: res.template.fileName,
                  fileUrl: res.template.fileUrl,
                  downloadUrl: res.template.downloadUrl,
                  previewUrl: res.template.previewUrl,
                  htmlPreviewUrl: res.template.htmlPreviewUrl,
                  updatedAt: res.template.updatedAt || d.syllabusTemplate?.updatedAt || new Date().toISOString(),
                  uploadedBy: res.template.uploadedBy,
                  fileSize: res.template.fileSize,
                }
              : undefined
          },
        )
      })
    } catch {
      // Offline/local mode — failed response is intentionally not cached
    }
  },

  /** Invalidate cached faculty-directory and syllabus queries after a direct server-side syllabus upload. */
  invalidateFacultySyllabusCaches: () => {
    invalidateSyncCache('facultyDirectory')
    invalidateSupabaseSyllabiCache()
  },

  /** Sync faculty accounts, subjects, and syllabi from the backend DB for all roles (including students). */
  refreshFacultyDirectory: async (force = false) => {
    try {
      await runDedupedSync('facultyDirectory', force, async (isCurrent) => {
        type FacultyResponse = {
          faculty?: Array<{
            id: string
            userId?: string
            name: string
            department: string
            subjects?: Array<{
              code: string
              title: string
              syllabusAvailable?: boolean
              syllabus?: { fileName?: string; fileUrl?: string; downloadUrl?: string; previewUrl?: string } | null
            }>
          }>
        }

        const dirFresh =
          !force &&
          (syncLastFetchedAt.directory ?? 0) > 0 &&
          Date.now() - (syncLastFetchedAt.directory ?? 0) < SYNC_TTL_MS.directory

        const [dirRes, facRes] = await Promise.allSettled([
          dirFresh
            ? Promise.resolve(null)
            : syncInflight.directory
              ? syncInflight.directory.then(() => null)
              : requestJson<{ users: User[] }>('/api/auth/directory'),
          requestJson<FacultyResponse>('/api/directory/faculty'),
        ])

        if (!isCurrent()) return

        const incomingUsers =
          dirRes.status === 'fulfilled' && dirRes.value && Array.isArray(dirRes.value.users)
            ? dirRes.value.users
            : null
        const incomingFaculty =
          facRes.status === 'fulfilled' && facRes.value && Array.isArray(facRes.value.faculty)
            ? facRes.value.faculty
            : null

        if (incomingUsers) {
          syncLastFetchedAt.directory = Date.now()
        }

        if (incomingUsers || incomingFaculty) {
          const removed = loadRemovedUsers()
          await mutateIfChanged(
            (state) => ({ users: state.users, faculty: state.faculty }),
            (d) => {
              if (incomingUsers) {
                applyDirectoryUsersToDraft(d, incomingUsers, removed)
              }
              if (incomingFaculty) {
                // Keep only faculty entries linked to registered user accounts (never backend demo baseline fac-1..fac-5)
                d.faculty = d.faculty.filter((f) => Boolean(f.userId))
                for (const entry of incomingFaculty) {
                  if (!entry.userId) continue
                  const matchedAccount = d.users.find((u) => u.id === entry.userId)
                  if (matchedAccount && (!matchedAccount.active || matchedAccount.role !== 'faculty')) continue
                  const entryId = String(entry.id)
                  const incomingSubjects = (entry.subjects ?? []).map((s) => ({
                    code: s.code,
                    title: s.title,
                    syllabusFile: s.syllabus?.fileName,
                    syllabusAvailable: s.syllabusAvailable === true,
                    syllabusUrl: s.syllabus?.fileUrl,
                    syllabusDownloadUrl: s.syllabus?.downloadUrl || s.syllabus?.fileUrl,
                    syllabusPreviewUrl: s.syllabus?.previewUrl,
                  }))
                  const idx = d.faculty.findIndex(
                    (f) => f.id === entryId || f.userId === entry.userId || f.name.toLowerCase() === entry.name.toLowerCase(),
                  )
                  if (idx >= 0) {
                    const existing = d.faculty[idx]
                    const merged = [...existing.subjects]
                    for (const sub of incomingSubjects) {
                      const subjectIndex = merged.findIndex((m) => m.code.toLowerCase() === sub.code.toLowerCase())
                      if (subjectIndex < 0) merged.push(sub)
                      else merged[subjectIndex] = { ...merged[subjectIndex], ...sub }
                    }
                    d.faculty[idx] = { ...existing, userId: entry.userId, department: entry.department || existing.department, subjects: merged }
                  } else {
                    d.faculty.push({
                      id: entryId,
                      userId: entry.userId,
                      name: entry.name,
                      department: entry.department,
                      subjects: incomingSubjects,
                    })
                  }
                }
              }
            },
          )
        }

        // Never stamp facultyDirectory cache TTL if /api/directory/faculty failed
        if (!incomingFaculty) {
          throw facRes.status === 'rejected'
            ? facRes.reason
            : new Error('Faculty directory response missing faculty list.')
        }
      })
    } catch {
      // Offline/local mode — failed response is intentionally not cached
    }
  },

  /** Faculty self-service: Sync subjects & syllabi edited in Faculty Profile into directory & syllabus catalog. */
  syncOwnFacultySubjects: (
    actor: User,
    subjects: Array<{
      code: string
      title: string
      semester?: string
      academicYear?: string
      syllabusFile?: string
      syllabusUrl?: string
    }>,
  ) =>
    mutate((d, at) => {
      if (actor.role !== 'faculty') return
      let fac = d.faculty.find((f) => f.userId === actor.id || f.name.toLowerCase() === actor.name.toLowerCase())
      if (!fac) {
        fac = {
          id: engine.nextId(d, 'fac-'),
          userId: actor.id,
          name: actor.name,
          department: actor.department || 'CESS',
          subjects: [],
        }
        d.faculty.push(fac)
      }
      fac.subjects = subjects
        .filter((s) => s.code.trim() && s.title.trim())
        .map((s) => ({
          code: s.code.trim().toUpperCase(),
          title: s.title.trim(),
          semester: s.semester?.trim() || undefined,
          academicYear: s.academicYear?.trim() || undefined,
          syllabusFile: s.syllabusFile?.trim() || undefined,
        }))

      if (!d.syllabi) d.syllabi = []
      for (const s of subjects) {
        const code = s.code.trim().toUpperCase()
        const title = s.title.trim()
        if (!code || !title || !s.syllabusFile || !s.syllabusUrl) continue
        const existing = d.syllabi.find(
          (rec) =>
            (rec.facultyId === fac!.id || rec.facultyUserId === actor.id) &&
            rec.subjectCode.trim().toUpperCase() === code,
        )
        if (existing) {
          existing.subjectTitle = title
          existing.fileName = s.syllabusFile.trim()
          existing.fileUrl = s.syllabusUrl
          existing.semester = s.semester?.trim() || existing.semester
          existing.academicYear = s.academicYear?.trim() || existing.academicYear
          existing.uploadedAt = at
        } else {
          d.syllabi.push({
            id: engine.nextId(d, 'syl-'),
            subjectCode: code,
            subjectTitle: title,
            facultyId: fac.id,
            facultyName: actor.name,
            facultyUserId: actor.id,
            department: actor.department || fac.department,
            academicYear: s.academicYear?.trim() || '2026-2027',
            semester: s.semester?.trim() || '1st Semester',
            fileName: s.syllabusFile.trim(),
            fileUrl: s.syllabusUrl,
            uploadedAt: at,
            status: 'active',
            version: 1,
          })
        }
      }
      invalidateSyncCache('facultyDirectory')
      invalidateSupabaseSyllabiCache()
    }, true),

  /** Faculty self-service: Upload or update syllabus for own subject. */
  uploadFacultySyllabus: (actor: User, facultyId: string, subjectCode: string, fileName: string, fileUrl: string, fileSizeKb: number) =>
    mutate((d) => {
      const fac = d.faculty.find((f) => f.id === facultyId)
      if (!fac) throw new FriendlyError('Faculty record not found.')
      const isOwner = actor.role === 'faculty' && facultyAccount(fac, d.users)?.id === actor.id
      if (!isOwner) {
        throw new FriendlyError('Only the assigned faculty member can upload or edit this course syllabus.')
      }
      const subject = fac.subjects.find((s) => s.code.trim().toLowerCase() === subjectCode.trim().toLowerCase())
      if (!subject) throw new FriendlyError(`Subject ${subjectCode} not found for this instructor.`)
      subject.syllabusFile = fileName.trim()
      subject.syllabusAvailable = true
      subject.syllabusUrl = fileUrl
      subject.syllabusDownloadUrl = fileUrl

      if (!d.syllabi) d.syllabi = []
      const existingSyl = d.syllabi.find(
        (s) =>
          s.facultyId === facultyId &&
          s.subjectCode.trim().toLowerCase() === subjectCode.trim().toLowerCase(),
      )
      if (existingSyl) {
        existingSyl.fileName = fileName.trim()
        existingSyl.fileUrl = fileUrl
        existingSyl.fileSizeKb = fileSizeKb
        existingSyl.uploadedAt = new Date().toISOString()
        existingSyl.status = 'active'
      } else {
        d.syllabi.push({
          id: engine.nextId(d, 'syl-'),
          subjectCode: subject.code,
          subjectTitle: subject.title,
          facultyId: fac.id,
          facultyName: fac.name,
          facultyUserId: fac.userId,
          department: fac.department,
          academicYear: '2026-2027',
          semester: '1st Semester',
          fileName: fileName.trim(),
          fileUrl,
          fileSizeKb,
          uploadedAt: new Date().toISOString(),
          status: 'active',
        })
      }
      invalidateSyncCache('facultyDirectory')
      invalidateSupabaseSyllabiCache()
    }),

  /** Faculty self-service: Remove syllabus from own subject. */
  removeFacultySyllabus: (actor: User, facultyId: string, subjectCode: string) =>
    mutate((d) => {
      const fac = d.faculty.find((f) => f.id === facultyId)
      if (!fac) throw new FriendlyError('Faculty record not found.')
      const isOwner = actor.role === 'faculty' && facultyAccount(fac, d.users)?.id === actor.id
      if (!isOwner) {
        throw new FriendlyError('Only the assigned faculty member can remove this course syllabus.')
      }
      const subject = fac.subjects.find((s) => s.code.trim().toLowerCase() === subjectCode.trim().toLowerCase())
      if (!subject) throw new FriendlyError(`Subject ${subjectCode} not found for this instructor.`)
      delete subject.syllabusFile
      subject.syllabusAvailable = false
      delete subject.syllabusUrl
      delete subject.syllabusDownloadUrl
      delete subject.syllabusPreviewUrl

      if (d.syllabi) {
        d.syllabi = d.syllabi.filter(
          (s) =>
            !(
              s.facultyId === facultyId &&
              s.subjectCode.trim().toLowerCase() === subjectCode.trim().toLowerCase()
            ),
        )
      }
      invalidateSyncCache('facultyDirectory')
      invalidateSupabaseSyllabiCache()
    }),

  /**
   * Dedicated Syllabus Management - Upload or update a syllabus record with versioning and replacement rules.
   */
  uploadSyllabusRecord: (
    actor: User,
    payload: {
      subjectCode: string
      subjectTitle: string
      academicYear?: string
      semester?: string
      fileName: string
      fileUrl: string
      fileSizeKb?: number
      description?: string
      department?: string
      facultyId?: string
      facultyName?: string
      changeNote?: string
      templateCompliant?: boolean
    },
  ) =>
    mutate((d) => {
      if (actor.role === 'student') {
        throw new FriendlyError('Students are not permitted to upload course syllabi.')
      }

      const code = payload.subjectCode.trim().toUpperCase()
      const title = payload.subjectTitle.trim()
      const fileName = payload.fileName.trim()
      const ay = payload.academicYear || '2026-2027'
      const sem = payload.semester || '1st Semester'

      if (!code) throw new FriendlyError('Course code is required (e.g. EDUC 101).')
      if (!title) throw new FriendlyError('Course title is required.')
      if (!fileName) throw new FriendlyError('Syllabus file is required.')

      if (!d.syllabi) d.syllabi = []

      // Faculty / Subject association
      let fac: FacultyEntry | undefined
      if (payload.facultyId) {
        fac = d.faculty.find((f) => f.id === payload.facultyId)
      } else if (payload.facultyName) {
        fac = d.faculty.find((f) => f.name.trim().toLowerCase() === payload.facultyName?.trim().toLowerCase())
      }

      if (!fac) {
        fac = d.faculty.find(
          (f) =>
            (f.userId && f.userId === actor.id) ||
            f.name.trim().toLowerCase() === actor.name.trim().toLowerCase(),
        )
      }

      if (!fac && actor.role === 'faculty') {
        fac = {
          id: engine.nextId(d, 'fac-'),
          userId: actor.id,
          name: actor.name,
          department: actor.department || payload.department || 'College of Education and Social Sciences',
          subjects: [],
        }
        d.faculty.push(fac)
      }

      const facultyName = fac ? fac.name : (payload.facultyName || actor.name)
      const facultyId = fac ? fac.id : (payload.facultyId || `fac-${actor.id}`)
      const department =
        fac?.department || actor.department || payload.department || 'College of Education and Social Sciences'

      const existingIdx = d.syllabi.findIndex(
        (s) =>
          s.subjectCode.trim().toUpperCase() === code &&
          s.academicYear === ay &&
          s.semester === sem,
      )

      if (existingIdx >= 0) {
        const existing = d.syllabi[existingIdx]
        if (
          actor.role === 'faculty' &&
          existing.facultyUserId &&
          existing.facultyUserId !== actor.id
        ) {
          throw new FriendlyError('Only the assigned instructor or College Secretary can update this course syllabus.')
        }

        // Version & Replacement Rules: archive current version into version history
        const prevVersion = existing.version || 1
        const history: SyllabusVersion[] = existing.versionHistory ? [...existing.versionHistory] : []
        history.push({
          version: prevVersion,
          fileName: existing.fileName,
          fileUrl: existing.fileUrl,
          fileSizeKb: existing.fileSizeKb,
          uploadedAt: existing.uploadedAt,
          uploadedBy: existing.facultyName,
          changeNote: existing.changeNote || 'Initial syllabus release',
        })

        d.syllabi[existingIdx] = {
          ...existing,
          subjectTitle: title,
          fileName,
          fileUrl: payload.fileUrl,
          fileSizeKb: payload.fileSizeKb,
          description: payload.description || existing.description,
          uploadedAt: new Date().toISOString(),
          status: 'active',
          version: prevVersion + 1,
          changeNote: payload.changeNote || 'Updated syllabus content and OBE alignment.',
          versionHistory: history,
          templateCompliant: payload.templateCompliant ?? true,
        }
      } else {
        const newRecord: SyllabusRecord = {
          id: engine.nextId(d, 'syl-'),
          subjectCode: code,
          subjectTitle: title,
          facultyId,
          facultyName,
          facultyUserId: fac?.userId || (actor.role === 'faculty' ? actor.id : undefined),
          department,
          academicYear: ay,
          semester: sem,
          fileName,
          fileUrl: payload.fileUrl,
          fileSizeKb: payload.fileSizeKb,
          description: payload.description || 'Outcome-Based Education (OBE) course syllabus.',
          uploadedAt: new Date().toISOString(),
          status: 'active',
          version: 1,
          changeNote: payload.changeNote || 'Initial syllabus release.',
          versionHistory: [],
          templateCompliant: payload.templateCompliant ?? true,
        }
        d.syllabi.push(newRecord)
      }

      if (fac) {
        let sub = fac.subjects.find((s) => s.code.trim().toUpperCase() === code)
        if (sub) {
          sub.title = title
          sub.syllabusFile = fileName
        } else {
          fac.subjects.push({
            code,
            title,
            syllabusFile: fileName,
          })
        }
      }
      invalidateSyncCache('facultyDirectory')
      invalidateSupabaseSyllabiCache()
    }),

  /**
   * Dedicated Syllabus Management - Delete a syllabus record.
   */
  deleteSyllabusRecord: (actor: User, syllabusId: string) =>
    mutate((d) => {
      if (!d.syllabi) return
      const target = d.syllabi.find((s) => s.id === syllabusId)
      if (!target) throw new FriendlyError('Syllabus record not found.')

      const isOwner =
        (target.facultyUserId && target.facultyUserId === actor.id) ||
        target.facultyName.trim().toLowerCase() === actor.name.trim().toLowerCase()
      const isSec = actor.role === 'secretary'

      if (!isOwner && !isSec) {
        throw new FriendlyError('Only the assigned instructor or College Secretary can remove this course syllabus.')
      }

      d.syllabi = d.syllabi.filter((s) => s.id !== syllabusId)

      const fac = d.faculty.find(
        (f) => f.id === target.facultyId || (f.userId && f.userId === target.facultyUserId),
      )
      if (fac) {
        const sub = fac.subjects.find(
          (s) => s.code.trim().toUpperCase() === target.subjectCode.trim().toUpperCase(),
        )
        if (sub) {
          delete sub.syllabusFile
        }
      }
      invalidateSyncCache('facultyDirectory')
      invalidateSupabaseSyllabiCache()
    }),

  /**
   * PB-57: Dedicated Table of Specifications (TOS) Management - Update template.
   */
  updateTosTemplate: (actor: User, fileName: string, fileUrl: string, fileSize?: string) =>
    mutate((d) => {
      if (actor.role !== 'secretary') {
        throw new FriendlyError('Only the College Secretary is authorized to update the institutional TOS template.')
      }
      d.tosTemplate = {
        fileName,
        updatedAt: new Date().toISOString(),
        uploadedBy: `${actor.name} (College Secretary)`,
        fileUrl,
        fileSize,
      }
    }),

  /**
   * PB-57: Dedicated Table of Specifications (TOS) Management - Upload/Replace TOS.
   */
  uploadTosRecord: (
    actor: User,
    payload: {
      subjectCode: string
      subjectTitle: string
      academicYear?: string
      semester?: string
      term?: 'Midterm' | 'Final' | 'Midterm & Final'
      examType?: string
      totalItems?: number
      cognitiveDistribution?: TosCognitiveLevels
      fileName: string
      fileUrl: string
      fileSizeKb?: number
      description?: string
      department?: string
    },
  ) =>
    mutate((d) => {
      if (actor.role === 'student') {
        throw new FriendlyError('Students are not permitted to upload Tables of Specifications.')
      }

      const code = payload.subjectCode.trim().toUpperCase()
      const title = payload.subjectTitle.trim()
      const fileName = payload.fileName.trim()
      const ay = payload.academicYear || '2026-2027'
      const sem = payload.semester || '1st Semester'
      const term = payload.term || 'Midterm'
      const examType = payload.examType || `${term} Examination`
      const totalItems = payload.totalItems ?? 0
      if (!Number.isInteger(totalItems) || totalItems < 1) throw new FriendlyError('Enter the total number of examination items.')

      if (!code) throw new FriendlyError('Course code is required (e.g. EDUC 101).')
      if (!title) throw new FriendlyError('Course title is required.')
      if (!fileName) throw new FriendlyError('TOS file is required.')

      if (!d.tos) d.tos = []

      let fac = d.faculty.find(
        (f) =>
          (f.userId && f.userId === actor.id) ||
          f.name.trim().toLowerCase() === actor.name.trim().toLowerCase(),
      )

      if (!fac && actor.role === 'faculty') {
        fac = {
          id: engine.nextId(d, 'fac-'),
          userId: actor.id,
          name: actor.name,
          department: actor.department || payload.department || 'College of Education and Social Sciences',
          subjects: [],
        }
        d.faculty.push(fac)
      }

      const facultyName = fac ? fac.name : actor.name
      const facultyId = fac ? fac.id : `fac-${actor.id}`
      const department =
        fac?.department || actor.department || payload.department || 'College of Education and Social Sciences'

      const existingIdx = d.tos.findIndex(
        (t) =>
          t.subjectCode.trim().toUpperCase() === code &&
          t.academicYear === ay &&
          t.semester === sem &&
          t.term === term,
      )

      if (existingIdx >= 0) {
        const existing = d.tos[existingIdx]
        if (
          actor.role === 'faculty' &&
          existing.facultyUserId &&
          existing.facultyUserId !== actor.id
        ) {
          throw new FriendlyError('Only the assigned instructor or College Secretary can update this Table of Specifications.')
        }

        d.tos[existingIdx] = {
          ...existing,
          subjectTitle: title,
          examType,
          totalItems,
          cognitiveDistribution: payload.cognitiveDistribution || existing.cognitiveDistribution,
          fileName,
          fileUrl: payload.fileUrl,
          fileSizeKb: payload.fileSizeKb,
          description: payload.description || existing.description,
          uploadedAt: new Date().toISOString(),
          status: 'active',
        }
      } else {
        const newRecord: TosRecord = {
          id: engine.nextId(d, 'tos-'),
          subjectCode: code,
          subjectTitle: title,
          facultyId,
          facultyName,
          facultyUserId: actor.id,
          department,
          academicYear: ay,
          semester: sem,
          term,
          examType,
          totalItems,
          cognitiveDistribution: payload.cognitiveDistribution,
          fileName,
          fileUrl: payload.fileUrl,
          fileSizeKb: payload.fileSizeKb,
          description: payload.description || `${term} assessment examination blueprint.`,
          uploadedAt: new Date().toISOString(),
          status: 'active',
        }
        d.tos.push(newRecord)
      }
    }),

  /**
   * PB-57: Dedicated Table of Specifications (TOS) Management - Delete TOS record.
   */
  deleteTosRecord: (actor: User, tosId: string) =>
    mutate((d) => {
      if (!d.tos) return
      const target = d.tos.find((t) => t.id === tosId)
      if (!target) throw new FriendlyError('TOS record not found.')

      const isOwner =
        (target.facultyUserId && target.facultyUserId === actor.id) ||
        target.facultyName.trim().toLowerCase() === actor.name.trim().toLowerCase()
      const isSec = actor.role === 'secretary'
      const isDean = actor.role === 'dean'

      if (!isOwner && !isSec && !isDean) {
        throw new FriendlyError('Only the assigned instructor or College Secretary can remove this Table of Specifications.')
      }

      d.tos = d.tos.filter((t) => t.id !== tosId)
    }),

  /**
   * PB-58: Create and Manage Document Folders - Create Folder.
   */
  createDocumentFolder: (
    actor: User,
    payload: {
      name: string
      description?: string
      category?: FolderCategory
      purpose?: string
      origin?: Origin
      allowedRoles?: Role[]
    },
  ) =>
    mutate((d) => {
      if (actor.role === 'student') {
        throw new FriendlyError('Students are not authorized to create repository folders.')
      }

      const name = payload.name.trim()
      if (!name) throw new FriendlyError('Folder name is required.')

      if (!d.folders) d.folders = []

      const exists = d.folders.some((f) => f.name.toLowerCase() === name.toLowerCase())
      if (exists) throw new FriendlyError(`A folder named "${name}" already exists.`)

      const folder: DocumentFolder = {
        id: engine.nextId(d, 'fld-'),
        name,
        description: payload.description?.trim() || 'Custom document collection folder.',
        category: payload.category || 'general',
        purpose: payload.purpose?.trim() || 'Organize and manage academic documents.',
        createdBy: actor.id,
        createdByName: actor.name,
        createdByRole: actor.role,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isSystem: false,
        origin: payload.origin ?? actor.origin ?? 'CESS',
        allowedRoles: payload.allowedRoles,
      }

      d.folders.push(folder)
      invalidateSyncCache('documentCatalog')
      void syncFolderCreate(folder)
      return folder
    }),

  /**
   * PB-58: Create and Manage Document Folders - Rename / Edit Folder.
   */
  renameDocumentFolder: (
    actor: User,
    folderId: string,
    payload: {
      name: string
      description?: string
      category?: FolderCategory
      purpose?: string
    },
  ) =>
    mutate((d) => {
      if (!d.folders) throw new FriendlyError('Folder not found.')
      const folder = d.folders.find((f) => f.id === folderId)
      if (!folder) throw new FriendlyError('Folder not found.')

      if (folder.isSystem && actor.role !== 'secretary') {
        throw new FriendlyError('System folders can only be modified by the College Secretary.')
      }

      const isOwner = folder.createdBy === actor.id
      const isPrivileged = actor.role === 'secretary' || actor.role === 'dean'

      if (!isOwner && !isPrivileged) {
        throw new FriendlyError('You do not have permission to modify this folder.')
      }

      const name = payload.name.trim()
      if (!name) throw new FriendlyError('Folder name is required.')

      const duplicate = d.folders.some(
        (f) => f.id !== folderId && f.name.toLowerCase() === name.toLowerCase(),
      )
      if (duplicate) throw new FriendlyError(`A folder named "${name}" already exists.`)

      folder.name = name
      if (payload.description !== undefined) folder.description = payload.description.trim()
      if (payload.category) folder.category = payload.category
      if (payload.purpose !== undefined) folder.purpose = payload.purpose.trim()
      folder.updatedAt = new Date().toISOString()
      invalidateSyncCache('documentCatalog')
      void syncFolderUpdate(folderId, {
        name,
        description: folder.description,
        category: folder.category,
        purpose: folder.purpose,
      })
    }),

  /**
   * PB-58: Create and Manage Document Folders - Delete Folder.
   */
  deleteDocumentFolder: (actor: User, folderId: string) =>
    mutate((d) => {
      if (!d.folders) return
      const folder = d.folders.find((f) => f.id === folderId)
      if (!folder) throw new FriendlyError('Folder not found.')

      if (folder.isSystem) {
        throw new FriendlyError('Official system category folders cannot be deleted.')
      }

      const isOwner = folder.createdBy === actor.id
      const isPrivileged = actor.role === 'secretary' || actor.role === 'dean'

      if (!isOwner && !isPrivileged) {
        throw new FriendlyError('You do not have permission to delete this folder.')
      }

      d.folders = d.folders.filter((f) => f.id !== folderId)

      // Unassign documents in this folder
      d.documents.forEach((doc) => {
        if (doc.folderId === folderId) {
          delete doc.folderId
        }
      })
      invalidateSyncCache('documentCatalog')
      invalidateSupabaseDocumentsCache()
      void syncFolderDelete(folderId)
    }),

  /**
   * PB-58: Move / Assign Document to Folder.
   */
  moveDocumentToFolder: (actor: User, docId: string, folderId: string | null) =>
    mutate((d) => {
      const doc = d.documents.find((doc) => doc.id === docId)
      if (!doc) throw new FriendlyError('Document not found.')

      const isRequester = doc.requesterId === actor.id
      const isStaff =
        actor.role === 'secretary' ||
        actor.role === 'dean' ||
        actor.role === 'chairperson' ||
        actor.role === 'ids_principal'

      if (!isRequester && !isStaff) {
        throw new FriendlyError('You are not authorized to organize this document.')
      }

      if (folderId) {
        const folder = (d.folders || []).find((f) => f.id === folderId)
        if (!folder) throw new FriendlyError('Target folder not found.')
        if (folder.origin && folder.origin !== (doc.origin ?? 'CESS')) {
          throw new FriendlyError('Choose a folder in the same unit as the document.')
        }
        doc.folderId = folderId
      } else {
        delete doc.folderId
      }
      doc.updatedAt = new Date().toISOString()
      invalidateSupabaseDocumentsCache()
    }),

  updateReminderDays: (actor: User, days: number) =>
    mutate((d) => {
      if (actor.role !== 'secretary') throw new FriendlyError('Only the College Secretary can change reminder settings.')
      if (!(days >= 1 && days <= 14)) throw new FriendlyError('Please choose a number of days between 1 and 14.')
      d.settings.reminderEveryDays = days
    }),

  /** PB-30: Batch trigger automated 3-day follow-up reminders across all eligible waiting documents */
  triggerReminders: (actor: User) => {
    let sentCount = 0
    mutate((d) => {
      if (actor.role !== 'secretary' && actor.role !== 'dean') {
        throw new FriendlyError('Only the College Secretary or Dean can dispatch follow-up reminders.')
      }
      const before = d.notifications.length
      engine.runReminders(d, Date.now())
      sentCount = d.notifications.length - before
    })
    return sentCount
  },

  /** PB-30: Dispatch an immediate follow-up reminder for a specific aging document, enforcing anti-duplicate rules */
  sendSingleReminder: (actor: User, docId: string) => {
    let officeName = ''
    mutate((d) => {
      if (actor.role !== 'secretary' && actor.role !== 'dean') {
        throw new FriendlyError('Only the College Secretary or Dean can dispatch follow-up reminders.')
      }
      officeName = engine.sendSingleReminder(d, docId, Date.now())
    })
    return officeName
  },

}
