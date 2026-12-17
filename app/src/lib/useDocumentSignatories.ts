import { useEffect, useMemo, useState } from 'react'
import type { DocxPreparedBy } from '../components/DocxViewer'
import { useDb } from '../data/store'
import type { DocRecord, SignaturePlacement } from '../data/types'
import { API_BASE_URL, apiFetch } from './authApi'

export type OfficialSignatoryRole = 'secretary' | 'chairperson' | 'dean'

export const ALLOWED_OFFICIAL_SIGNATORY_ROLES: OfficialSignatoryRole[] = [
  'secretary',
  'chairperson',
  'dean',
]

export const OFFICIAL_OFFICE_LABELS: Record<OfficialSignatoryRole, string> = {
  secretary: 'College Secretary',
  chairperson: 'Department Chairperson',
  dean: 'College Dean',
}

export interface DetectedSignatoryItem {
  role: OfficialSignatoryRole
  officeLabel: string
  matchedText?: string
  source: 'docx' | 'route'
}

export interface OfficialSignatoryItem {
  role: OfficialSignatoryRole
  officeLabel: string
  detected: boolean
  source: 'docx' | 'route' | 'signature'
  status: 'signed' | 'pending'
  signerId?: string | null
  signerName?: string
  signatureUrl?: string | null
  signedAt?: string | null
  actionType?: string | null
  placement?: SignaturePlacement | null
}

interface DocumentSignatoriesPayload {
  preparedBy?: DocxPreparedBy | null
  detectedSignatories?: DetectedSignatoryItem[]
  officialSignatories?: OfficialSignatoryItem[]
}

export interface DocumentSignatoriesState {
  preparedBy: DocxPreparedBy | null
  detectedSignatories: DetectedSignatoryItem[]
  officialSignatories: OfficialSignatoryItem[]
}

function isAllowedOfficialRole(value: string | undefined | null): value is OfficialSignatoryRole {
  return value === 'secretary' || value === 'chairperson' || value === 'dean'
}

export function useDocumentSignatories(
  doc: DocRecord | undefined,
  options: { enabled?: boolean } = {},
): DocumentSignatoriesState {
  const enabled = Boolean(doc) && (options.enabled ?? true)
  const db = useDb()
  const users = db.users

  const fallback = useMemo<DocumentSignatoriesState>(() => {
    if (!doc || !enabled) {
      return { preparedBy: null, detectedSignatories: [], officialSignatories: [] }
    }

    const requester = users.find((u) => String(u.id) === String(doc.requesterId))
    const isFacultyDoc = requester?.role === 'faculty' || doc.requesterRole === 'faculty'
    let preparedBy: DocxPreparedBy | null = null
    if (isFacultyDoc) {
      const name = requester?.name || doc.requesterName || ''
      const signatureUrl = requester?.signatureImage || null
      if (name || signatureUrl) preparedBy = { name, signatureUrl }
    }

    // Derive required CESS official signatories from active route strictly capped at Sec / Chair / Dean
    const routeRoles = new Set<OfficialSignatoryRole>()
    for (const step of doc.route ?? []) {
      if (isAllowedOfficialRole(step.office)) {
        routeRoles.add(step.office)
      }
    }

    const currentRevSigs = (doc.signatures ?? []).filter((s) => s.revision === doc.revision)
    const signedByRole = new Map<OfficialSignatoryRole, (typeof currentRevSigs)[number]>()
    for (const sig of currentRevSigs) {
      if (isAllowedOfficialRole(sig.office)) {
        signedByRole.set(sig.office, sig)
      }
    }

    const detectedSignatories: DetectedSignatoryItem[] = ALLOWED_OFFICIAL_SIGNATORY_ROLES
      .filter((role) => routeRoles.has(role))
      .map((role) => ({
        role,
        officeLabel: OFFICIAL_OFFICE_LABELS[role],
        matchedText: OFFICIAL_OFFICE_LABELS[role],
        source: 'route' as const,
      }))

    const officialSignatories: OfficialSignatoryItem[] = ALLOWED_OFFICIAL_SIGNATORY_ROLES
      .filter((role) => routeRoles.has(role) || signedByRole.has(role))
      .map((role) => {
        const sig = signedByRole.get(role)
        const signerUser = sig?.signerId
          ? users.find((u) => String(u.id) === String(sig.signerId))
          : undefined
        return {
          role,
          officeLabel: OFFICIAL_OFFICE_LABELS[role],
          detected: routeRoles.has(role),
          source: routeRoles.has(role) ? 'route' : 'signature',
          status: sig ? 'signed' : 'pending',
          signerId: sig?.signerId ?? null,
          signerName: sig?.signerName ?? '',
          signatureUrl: sig?.image || signerUser?.signatureImage || null,
          signedAt: sig?.signedAt ?? null,
          actionType: null,
          placement: sig?.placement ?? null,
        }
      })

    return { preparedBy, detectedSignatories, officialSignatories }
  }, [doc, enabled, users])

  const sigCount = doc?.signatures?.length ?? 0
  const revision = doc?.revision ?? 1
  const status = doc?.status ?? ''
  const apiKey = enabled && doc && API_BASE_URL
    ? `/api/documents/${encodeURIComponent(doc.id)}/signatory|r${revision}|s${sigCount}|${status}`
    : ''

  const [fetched, setFetched] = useState<{ key: string; data: DocumentSignatoriesPayload } | null>(null)

  useEffect(() => {
    if (!apiKey || !doc) return
    let active = true
    const path = `/api/documents/${encodeURIComponent(doc.id)}/signatory`
    apiFetch(path)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: DocumentSignatoriesPayload | null) => {
        if (active && payload) {
          setFetched({ key: apiKey, data: payload })
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [apiKey, doc])

  return useMemo<DocumentSignatoriesState>(() => {
    if (!enabled) {
      return { preparedBy: null, detectedSignatories: [], officialSignatories: [] }
    }
    if (!apiKey || fetched?.key !== apiKey) {
      return fallback
    }
    const payload = fetched.data
    const preparedBy = payload.preparedBy
      ? {
          name: payload.preparedBy.name || fallback.preparedBy?.name || '',
          signatureUrl: payload.preparedBy.signatureUrl ?? fallback.preparedBy?.signatureUrl ?? null,
        }
      : fallback.preparedBy

    const detectedSignatories = Array.isArray(payload.detectedSignatories)
      ? payload.detectedSignatories.filter((item) => isAllowedOfficialRole(item.role))
      : fallback.detectedSignatories

    const officialSignatories = Array.isArray(payload.officialSignatories)
      ? payload.officialSignatories
          .filter((item) => isAllowedOfficialRole(item.role))
          .map((item) => {
            const fallbackItem = fallback.officialSignatories.find((f) => f.role === item.role)
            return {
              ...item,
              signatureUrl: item.signatureUrl ?? fallbackItem?.signatureUrl ?? null,
              signerName: item.signerName || fallbackItem?.signerName || '',
              placement: item.placement ?? fallbackItem?.placement ?? null,
            }
          })
      : fallback.officialSignatories

    return { preparedBy, detectedSignatories, officialSignatories }
  }, [enabled, apiKey, fetched, fallback])
}
