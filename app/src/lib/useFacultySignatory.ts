import { useEffect, useMemo, useState } from 'react'
import type { DocxPreparedBy } from '../components/DocxViewer'
import { useDb } from '../data/store'
import { API_BASE_URL, apiFetch } from './authApi'

interface UseFacultySignatoryOptions {
  enabled: boolean
  /** Explicit backend signatory path, e.g. `/api/documents/:id/signatory` or `/api/directory/syllabi/:id/signatory`. */
  apiPath?: string
  /** Owning faculty user's UUID (falls back to `/api/directory/faculty/:id/signatory` when `apiPath` is omitted). */
  facultyUserId?: string
  /** Optional directory faculty entry ID when `facultyUserId` is unavailable. */
  facultyId?: string
  /** Display name fallback when offline or before backend response arrives. */
  facultyName?: string
}

export function useFacultySignatory({
  enabled,
  apiPath,
  facultyUserId,
  facultyId,
  facultyName,
}: UseFacultySignatoryOptions): DocxPreparedBy | null {
  const db = useDb()

  const fallback = useMemo<DocxPreparedBy | null>(() => {
    if (!enabled) return null
    const matchedUser = db.users.find(
      (u) =>
        (facultyUserId && String(u.id) === String(facultyUserId)) ||
        (facultyName &&
          u.role === 'faculty' &&
          u.name.trim().toLowerCase() === facultyName.trim().toLowerCase()),
    )
    const sig = matchedUser?.signatureImage || null
    const displayName = matchedUser?.name || facultyName || ''
    if (!displayName && !sig) return null
    return { name: displayName, signatureUrl: sig }
  }, [enabled, db.users, facultyUserId, facultyName])

  const resolvedApiPath = useMemo(() => {
    if (!enabled) return undefined
    if (apiPath) return apiPath
    const lookupId = (facultyUserId || facultyId || '').trim()
    if (!lookupId || !API_BASE_URL) return undefined
    return `/api/directory/faculty/${encodeURIComponent(lookupId)}/signatory`
  }, [enabled, apiPath, facultyUserId, facultyId])

  const [fetched, setFetched] = useState<{ path: string; data: DocxPreparedBy | null } | null>(null)

  useEffect(() => {
    if (!enabled || !resolvedApiPath) return
    let active = true
    apiFetch(resolvedApiPath)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { preparedBy?: DocxPreparedBy | null } | null) => {
        if (active && payload && Object.prototype.hasOwnProperty.call(payload, 'preparedBy')) {
          setFetched({ path: resolvedApiPath, data: payload.preparedBy ?? null })
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [enabled, resolvedApiPath])

  return useMemo<DocxPreparedBy | null>(() => {
    if (!enabled) return null
    if (resolvedApiPath && fetched?.path === resolvedApiPath) {
      if (!fetched.data) return fallback
      const name = fetched.data.name || fallback?.name || ''
      const signatureUrl = fetched.data.signatureUrl ?? fallback?.signatureUrl ?? null
      if (!name && !signatureUrl) return null
      return { name, signatureUrl }
    }
    return fallback
  }, [enabled, resolvedApiPath, fetched, fallback])
}
