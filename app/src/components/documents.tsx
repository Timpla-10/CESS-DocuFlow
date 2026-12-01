import {
  AlertTriangle,
  ArrowRight,
  Check,
  CircleDot,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Hourglass,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Paperclip,
  RotateCcw,
  Search,
  SearchX,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DocumentPreviewModal } from './DocumentPreviewModal'
export { DocumentPreviewModal } from './DocumentPreviewModal'
import {
  OFFICE_HELP,
  OFFICE_LABEL,
  STATUS_FILTER_LABEL,
  controlNumber,
  docAcademicYear,
  externalOfficeLabel,
  historyTitle,
  historyTone,
  locationLabel,
  locationLabelForStaff,
  revisionLabel,
  statusView,
  type Tone,
} from '../content/language'
import { buildRoute, lastSubmittedAt } from '../data/engine'
import { byNewest, byOldest, daysWaiting, isDelayed, typeOf, userById } from '../data/selectors'
import { isCustomDocumentType } from '../data/customDocumentTypes'
import type { Attachment, Database, DocRecord, HistoryEntry, OfficeId, RouteStep, Status } from '../data/types'
import { formatDate, formatDateTime, plural, timeAgo } from '../lib/time'
import { Input, Select } from './form'
import { Avatar, Badge, EmptyState, Tooltip, cn } from './ui'
import { useUser } from '../app/session'
import { useToast } from './Toast'
import { downloadPermittedDocument, generateNonPublicSecureLink } from '../lib/documentSecurity'

/* ------------------------------------------------------------------------ */
/* Status                                                                    */
/* ------------------------------------------------------------------------ */

export function StatusBadge({ doc, audience, db }: { doc: DocRecord; audience: 'requester' | 'staff'; db?: Database }) {
  const v = statusView(doc, audience, db)
  return <Badge tone={v.tone}>{v.label}</Badge>
}

export function DelayedBadge({ audience }: { audience: 'requester' | 'staff' }) {
  return (
    <Badge tone="warning" dot={false} className="whitespace-nowrap shrink-0">
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <Hourglass className="size-3 shrink-0" aria-hidden />
        <span>{audience === 'requester' ? 'Taking longer than usual' : 'Delayed'}</span>
      </span>
    </Badge>
  )
}

/* ------------------------------------------------------------------------ */
/* Filters (REQ-REC-5, REQ-MON-4, REQ-WFM-5, REQ-ORD-2)                      */
/* ------------------------------------------------------------------------ */

export interface Filters {
  q: string
  status: '' | Status
  type: string
  origin: '' | 'CESS' | 'IDS'
  office: string
  dateFrom: string
  dateTo: string
  sort: 'oldest' | 'newest'
}

export function useDocumentFilters(db: Database, docs: DocRecord[], initialSort: Filters['sort'] = 'oldest') {
  const [filters, setFilters] = useState<Filters>({
    q: '',
    status: '',
    type: '',
    origin: '',
    office: '',
    dateFrom: '',
    dateTo: '',
    sort: initialSort,
  })
  const result = useMemo(() => {
    const q = filters.q.trim().toLowerCase()
    const fromMs = filters.dateFrom ? new Date(`${filters.dateFrom}T00:00:00`).getTime() : null
    const toMs = filters.dateTo ? new Date(`${filters.dateTo}T23:59:59.999`).getTime() : null

    return docs
      .filter((d) => {
        if (filters.status && d.status !== filters.status) return false
        if (filters.type && d.typeId !== filters.type) return false
        if (filters.origin && d.origin !== filters.origin) return false
        if (filters.office) {
          if (filters.office.startsWith('ext:')) {
            const extId = filters.office.slice(4)
            if (d.status !== 'with_external' || d.externalOffice !== extId) return false
          } else {
            if (d.currentOffice !== filters.office) return false
          }
        }
        if (fromMs !== null || toMs !== null) {
          const subMs = new Date(lastSubmittedAt(d)).getTime()
          if (fromMs !== null && subMs < fromMs) return false
          if (toMs !== null && subMs > toMs) return false
        }
        if (!q) return true
        const req = userById(db, d.requesterId)
        const type = typeOf(db, d)
        const folder = db.folders?.find((f) => f.id === d.folderId)
        const officeName = d.currentOffice ? (OFFICE_LABEL[d.currentOffice] ?? '') : ''
        const locationStr = locationLabel(d, db)
        const statusLabel = STATUS_FILTER_LABEL[d.status] ?? d.status

        const hay = [
          controlNumber(d),
          d.id,
          d.title,
          d.description ?? '',
          type?.name ?? '',
          type?.summary ?? '',
          folder?.name ?? '',
          folder?.category ?? '',
          req?.name ?? '',
          req?.email ?? '',
          req?.department ?? '',
          d.origin,
          statusLabel,
          officeName,
          locationStr,
        ]
          .join(' ')
          .toLowerCase()
        return hay.includes(q)
      })
      .sort(filters.sort === 'oldest' ? byOldest : byNewest)
  }, [db, docs, filters])
  const active = !!(
    filters.q ||
    filters.status ||
    filters.type ||
    filters.origin ||
    filters.office ||
    filters.dateFrom ||
    filters.dateTo
  )
  const clear = () =>
    setFilters((f) => ({ ...f, q: '', status: '', type: '', origin: '', office: '', dateFrom: '', dateTo: '' }))
  return { filters, setFilters, result, active, clear }
}

const ALL_INTERNAL_OFFICES: OfficeId[] = ['secretary', 'chairperson', 'ids_principal', 'dean', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor']

export function FilterBar({
  db,
  documentTypes = db.documentTypes,
  filters,
  setFilters,
  showOrigin,
  showOffice,
  showDateRange = true,
  statuses,
  audience,
  searchLabel,
}: {
  db: Database
  documentTypes?: Database['documentTypes']
  filters: Filters
  setFilters: (f: Filters) => void
  showOrigin?: boolean
  showOffice?: boolean
  showDateRange?: boolean
  statuses?: Status[]
  audience: 'student' | 'faculty' | 'all'
  searchLabel: string
}) {
  const types = documentTypes.filter((t) => audience === 'all' || t.audience === audience)
  const statusList = statuses ?? (Object.keys(STATUS_FILTER_LABEL) as Status[])
  const activeCount = [
    !!filters.q,
    !!filters.status,
    !!filters.type,
    !!filters.origin,
    !!filters.office,
    !!(filters.dateFrom || filters.dateTo),
  ].filter(Boolean).length

  return (
    <div className="w-full min-w-0 space-y-3.5 border-b border-ink-100 p-3 sm:px-6 sm:py-5">
      <div className="flex w-full min-w-0 flex-wrap items-end gap-2.5 sm:gap-3.5">
        <div className="relative w-full min-w-0 flex-1 sm:w-auto sm:min-w-[220px]">
          <label htmlFor="doc-search" className="mb-1 block text-xs font-semibold text-ink-600">
            Search
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
            <Input
              id="doc-search"
              type="search"
              value={filters.q}
              onChange={(e) => setFilters({ ...filters, q: e.target.value })}
              placeholder={searchLabel}
              className="w-full pl-10 pr-4"
            />
          </div>
        </div>
        {statusList.length > 1 && (
          <FilterSelect label="Status" value={filters.status} onChange={(v) => setFilters({ ...filters, status: v as Filters['status'] })}>
            <option value="">All statuses</option>
            {statusList.map((s) => (
              <option key={s} value={s}>
                {STATUS_FILTER_LABEL[s]}
              </option>
            ))}
          </FilterSelect>
        )}
        <FilterSelect label="Document type" value={filters.type} onChange={(v) => setFilters({ ...filters, type: v })}>
          <option value="">All document types</option>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {audience === 'all' && isCustomDocumentType(t.id) ? `Others (${t.audience === 'student' ? 'Students' : 'Faculty'})` : t.name}
            </option>
          ))}
        </FilterSelect>
        {showOrigin && (
          <FilterSelect label="Origin / Unit" value={filters.origin} onChange={(v) => setFilters({ ...filters, origin: v as Filters['origin'] })}>
            <option value="">All Units</option>
            <option value="CESS">CESS</option>
            <option value="IDS">IDS</option>
          </FilterSelect>
        )}
        {showOffice && (
          <FilterSelect label="Holding office" value={filters.office} onChange={(v) => setFilters({ ...filters, office: v })}>
            <option value="">All offices</option>
            <optgroup label="College & Reviewing Offices">
              {ALL_INTERNAL_OFFICES.map((off) => (
                <option key={off} value={off}>
                  {OFFICE_LABEL[off]}
                </option>
              ))}
            </optgroup>
            {db.externalOffices.length > 0 && (
              <optgroup label="External Offices">
                {db.externalOffices.map((ext) => (
                  <option key={ext.id} value={`ext:${ext.id}`}>
                    {ext.shortLabel}
                  </option>
                ))}
              </optgroup>
            )}
          </FilterSelect>
        )}
        <FilterSelect label="Order by Date" value={filters.sort} onChange={(v) => setFilters({ ...filters, sort: v as Filters['sort'] })}>
          <option value="oldest">Oldest first (Default)</option>
          <option value="newest">Newest first</option>
        </FilterSelect>
      </div>

      {showDateRange && (
        <div className="flex w-full min-w-0 flex-wrap items-end gap-2.5 pt-1 sm:gap-3.5">
          <label className="block w-full min-w-0 sm:w-auto">
            <span className="mb-1 block text-xs font-semibold text-ink-600">Submitted from date</span>
            <Input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })}
              className="h-10 w-full min-w-0 text-sm sm:w-44"
            />
          </label>
          <label className="block w-full min-w-0 sm:w-auto">
            <span className="mb-1 block text-xs font-semibold text-ink-600">Submitted to date</span>
            <Input
              type="date"
              value={filters.dateTo}
              onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })}
              className="h-10 w-full min-w-0 text-sm sm:w-44"
            />
          </label>
          {(filters.dateFrom || filters.dateTo || filters.office || filters.status || filters.type || filters.origin || filters.q) && (
            <button
              type="button"
              onClick={() =>
                setFilters({
                  ...filters,
                  q: '',
                  status: '',
                  type: '',
                  origin: '',
                  office: '',
                  dateFrom: '',
                  dateTo: '',
                })
              }
              className="inline-flex h-10 items-center justify-center rounded-lg bg-brand-50/70 px-3.5 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 transition-colors"
            >
              Reset filters
            </button>
          )}
        </div>
      )}

      {/* Active Filter Chips with Individual Clear Controls across Queues and Repositories */}
      {activeCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-ink-100 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-ink-600">
            <SlidersHorizontal className="size-3.5 text-brand-600" />
            <span>Active Filters ({activeCount}):</span>
          </div>

          {filters.q && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>Search: “{filters.q}”</span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, q: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove search filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          {filters.status && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>Status: {STATUS_FILTER_LABEL[filters.status] || filters.status}</span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, status: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove status filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          {filters.type && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>Type: {types.find((t) => t.id === filters.type)?.name || filters.type}</span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, type: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove document type filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          {filters.origin && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>Origin: {filters.origin}</span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, origin: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove origin filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          {filters.office && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>
                Office:{' '}
                {filters.office.startsWith('ext:')
                  ? db.externalOffices.find((e) => `ext:${e.id}` === filters.office)?.shortLabel || filters.office
                  : OFFICE_LABEL[filters.office as OfficeId] || filters.office}
              </span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, office: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove office filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          {(filters.dateFrom || filters.dateTo) && (
            <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2.5 py-1 font-medium text-brand-800 ring-1 ring-inset ring-brand-200">
              <span>
                Date: {filters.dateFrom ? formatDate(filters.dateFrom) : 'Start'} to{' '}
                {filters.dateTo ? formatDate(filters.dateTo) : 'Latest'}
              </span>
              <button
                type="button"
                onClick={() => setFilters({ ...filters, dateFrom: '', dateTo: '' })}
                className="text-brand-600 hover:text-danger-600 ml-0.5"
                aria-label="Remove date range filter"
              >
                <X className="size-3" />
              </button>
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              setFilters({
                ...filters,
                q: '',
                status: '',
                type: '',
                origin: '',
                office: '',
                dateFrom: '',
                dateTo: '',
              })
            }
            className="text-xs font-bold text-brand-700 hover:text-danger-700 hover:underline ml-1"
          >
            Clear all filters
          </button>
        </div>
      )}
    </div>
  )
}

function FilterSelect({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="block w-full min-w-0 sm:w-auto">
      <span className="mb-1 block text-xs font-semibold text-ink-600">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full min-w-0 sm:min-w-[150px]">
        {children}
      </Select>
    </label>
  )
}

/** REQ-WFM-9: Export a list of records for a chosen period as CSV. */
export function exportDocumentsCsv(db: Database, docs: DocRecord[], filePrefix = 'CESS_DocuFlow_Records') {
  const headers = [
    'Control Number',
    'Revision',
    'Document Type',
    'Title',
    'Origin',
    'Requester',
    'Requester Email',
    'Submitted At',
    'Last Updated At',
    'Status',
    'Current Office / Location',
    'Days Waiting',
    'Delayed',
  ]
  const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`
  const rows = docs.map((d) => {
    const t = typeOf(db, d)
    const req = userById(db, d.requesterId)
    const status = statusView(d, 'staff', db).label
    const loc = locationLabelForStaff(d, db)
    const waited = String(daysWaiting(d))
    const delayed = isDelayed(db, d) ? 'Yes' : 'No'
    return [
      controlNumber(d),
      `REV${String(d.revision).padStart(2, '0')}`,
      t?.name ?? d.typeId,
      d.title,
      d.origin,
      req?.name ?? '',
      req?.email ?? '',
      formatDateTime(d.submittedAt),
      formatDateTime(d.updatedAt),
      status,
      loc,
      waited,
      delayed,
    ]
      .map(escapeCsv)
      .join(',')
  })
  const csv = [headers.map(escapeCsv).join(','), ...rows].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const dateTag = new Date().toISOString().slice(0, 10)
  a.href = url
  a.download = `${filePrefix}_${dateTag}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

/* ------------------------------------------------------------------------ */
/* Document list                                                             */
/* ------------------------------------------------------------------------ */

export type DocumentViewMode = 'cards' | 'table'

export function DocumentViewToggle({ value, onChange }: {
  value: DocumentViewMode
  onChange: (mode: DocumentViewMode) => void
}) {
  return (
    <div role="group" aria-label="View as" className="flex items-center gap-2">
      <span className="text-2xs font-semibold text-ink-500">View as:</span>
      <div className="flex items-center rounded-lg bg-ink-100 p-0.5 text-xs">
        {(['cards', 'table'] as const).map((mode) => {
          const isCards = mode === 'cards'
          const label = isCards ? 'Cards' : 'Table'
          const Icon = isCards ? LayoutGrid : List
          return (
            <Tooltip key={mode} content={isCards ? 'Display requests as cards' : 'Display requests as a table'}>
              <button
                type="button"
                aria-label={`${label} view`}
                aria-pressed={value === mode}
                onClick={() => onChange(mode)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium',
                  value === mode ? 'bg-white text-brand-900 shadow-2xs' : 'text-ink-600 hover:text-ink-900',
                )}
              >
                <Icon className="size-3.5" aria-hidden /> {label}
              </button>
            </Tooltip>
          )
        })}
      </div>
    </div>
  )
}

export function DocumentList({
  db,
  docs,
  audience,
  empty,
  showRequester,
  showWaiting,
  filteredEmpty,
}: {
  db: Database
  docs: DocRecord[]
  audience: 'requester' | 'staff'
  empty: ReactNode
  showRequester?: boolean
  showWaiting?: boolean
  /** Shown when filters hide every result. */
  filteredEmpty?: { onClear: () => void } | null
}) {
  const navigate = useNavigate()
  if (docs.length === 0) {
    if (filteredEmpty)
      return (
        <EmptyState
          icon={SearchX}
          title="No documents match your search"
          action={
            <button type="button" onClick={filteredEmpty.onClear} className="text-sm font-semibold text-brand-700 hover:underline">
              Clear search and filters
            </button>
          }
        >
          Try a different word, or clear the filters to see everything again.
        </EmptyState>
      )
    return <>{empty}</>
  }

  return (
    <>
      {/* Desktop table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-ink-100 text-xs font-semibold uppercase tracking-wider text-ink-500">
              <th className="px-6 py-4 min-w-[280px]">Document</th>
              {showRequester && <th className="px-6 py-4 min-w-[220px]">Requester</th>}
              <th className="px-6 py-4 min-w-[150px] whitespace-nowrap">Submitted</th>
              <th className="px-6 py-4 min-w-[190px]">{audience === 'requester' ? 'Where it is now' : 'Currently with'}</th>
              <th className="px-6 py-4 min-w-[170px] whitespace-nowrap">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100">
            {docs.map((d) => {
              const type = typeOf(db, d)
              const req = userById(db, d.requesterId)
              const delayed = isDelayed(db, d)
              const highlight = audience === 'requester' && (d.status === 'returned' || d.status === 'ready')
              return (
                <tr
                  key={d.id}
                  onClick={() => navigate(`/app/documents/${d.id}`)}
                  className={cn(
                    'group cursor-pointer transition-colors hover:bg-brand-50/70',
                    highlight && d.status === 'returned' && 'bg-danger-50/40',
                    highlight && d.status === 'ready' && 'bg-success-50/50',
                  )}
                >
                  <td className="min-w-[280px] max-w-md lg:max-w-xl px-6 py-4.5">
                    <Link
                      to={`/app/documents/${d.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="block truncate font-semibold text-ink-900 group-hover:text-brand-700 leading-snug"
                    >
                      {d.title}
                    </Link>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-500">
                      <span className="rounded bg-brand-50 px-1.5 py-0.5 font-bold text-brand-700 ring-1 ring-inset ring-brand-200/60">
                        AY {docAcademicYear(d)}
                      </span>
                      <span>·</span>
                      <span>{type?.name}</span>
                      <span>·</span>
                      <span className="font-mono">{controlNumber(d)}</span>
                      {d.encodedBySecretary && ' · Walk-in'}
                    </span>
                  </td>
                  {showRequester && (
                    <td className="min-w-[220px] px-6 py-4.5">
                      <div className="flex items-center gap-3">
                        <Avatar name={req?.name ?? '?'} size="sm" className="shrink-0" />
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-ink-800">{req?.name}</div>
                          <div className="mt-0.5 text-xs text-ink-500">
                            {req?.role === 'student' ? 'Student' : 'Faculty'}
                          </div>
                        </div>
                      </div>
                    </td>
                  )}
                  <td className="whitespace-nowrap min-w-[150px] px-6 py-4.5 text-ink-600">
                    <div className="font-medium text-ink-800">{formatDate(lastSubmittedAt(d))}</div>
                    <div className="mt-0.5 text-[11px] text-ink-400">Updated {timeAgo(d.updatedAt)}</div>
                  </td>
                  <td className="min-w-[190px] px-6 py-4.5">
                    <div className="font-medium text-ink-800">
                      {audience === 'requester' ? locationLabel(d, db) : locationLabelForStaff(d, db)}
                    </div>
                    {showWaiting && (d.status === 'with_office' || d.status === 'with_external' || d.status === 'submitted') && (
                      <div className="mt-0.5 text-xs text-ink-500">Waiting {plural(daysWaiting(d), 'day')}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap min-w-[170px] px-6 py-4.5">
                    <div className="inline-flex flex-wrap items-center gap-1.5">
                      <StatusBadge doc={d} audience={audience} db={db} />
                      {delayed && <DelayedBadge audience={audience} />}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <ul className="w-full min-w-0 max-w-full divide-y divide-ink-100 overflow-hidden md:hidden">
        {docs.map((d) => {
          const type = typeOf(db, d)
          const req = userById(db, d.requesterId)
          const highlight = audience === 'requester' && (d.status === 'returned' || d.status === 'ready')
          return (
            <li
              key={d.id}
              className={cn(
                'w-full min-w-0 max-w-full overflow-hidden transition-colors',
                highlight && d.status === 'returned' && 'bg-danger-50/30',
                highlight && d.status === 'ready' && 'bg-success-50/40',
              )}
            >
              <Link to={`/app/documents/${d.id}`} className="block w-full min-w-0 max-w-full px-3 py-3.5 hover:bg-brand-50/70 sm:px-4 sm:py-4">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="rounded bg-brand-50 px-1.5 py-0.5 text-2xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200/60">
                    AY {docAcademicYear(d)}
                  </span>
                  <span className="font-mono text-xs font-bold text-brand-900 bg-brand-50 px-1.5 py-0.5 rounded border border-brand-200">
                    {controlNumber(d)}
                  </span>
                  <Badge tone="neutral" dot={false}>
                    {revisionLabel(d.revision)}
                  </Badge>
                  {d.encodedBySecretary && (
                    <Badge tone="brand" dot={false}>
                      Walk-in
                    </Badge>
                  )}
                </div>

                <div className="mt-1.5 flex w-full min-w-0 items-start justify-between gap-2 sm:gap-3">
                  <div className="min-w-0 flex-1 break-words">
                    <p className="font-bold text-ink-950 break-words">{d.title}</p>
                    <p className="mt-0.5 text-xs text-ink-500 break-words">
                      {type?.name}
                      {showRequester && req ? ` · ${req.name}` : ''}
                    </p>
                  </div>
                  <ArrowRight className="mt-1 size-4 shrink-0 text-ink-400" aria-hidden />
                </div>

                <div className="mt-2.5 flex w-full min-w-0 flex-wrap items-center gap-1.5 sm:gap-2 text-xs">
                  <StatusBadge doc={d} audience={audience} db={db} />
                  {isDelayed(db, d) && <DelayedBadge audience={audience} />}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100/70 pt-2 text-2xs text-ink-500">
                  <div className="font-medium text-ink-700">
                    <span className="text-ink-400">Location: </span>
                    {audience === 'requester' ? locationLabel(d, db) : locationLabelForStaff(d, db)}
                  </div>
                  <div className="text-right">
                    <span>Submitted {formatDate(lastSubmittedAt(d))}</span>
                    <span className="ml-1.5 text-ink-400">· Updated {timeAgo(d.updatedAt)}</span>
                  </div>
                </div>

                {audience === 'requester' && d.status === 'returned' && d.returnInfo && (
                  <div className="mt-2.5 rounded-lg border border-danger-200 bg-danger-50/90 p-2.5 text-xs text-danger-900">
                    <span className="font-bold">Return reason: </span>
                    <span>{d.returnInfo.reasons}</span>
                  </div>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
    </>
  )
}

/* ------------------------------------------------------------------------ */
/* Processing history tones & grouping helpers                               */
/* ------------------------------------------------------------------------ */

const dotTone: Record<Tone, string> = {
  brand: 'bg-brand-600',
  neutral: 'bg-ink-400',
  success: 'bg-success-500',
  warning: 'bg-warning-500',
  danger: 'bg-danger-500',
  ids: 'bg-ids-400',
  dsee: 'bg-dsee-300',
  dssh: 'bg-dssh-600',
}

/**
 * Maps chronological history milestones to their corresponding reviewing office step.
 */
function groupHistoryByStep(steps: RouteStep[], history: HistoryEntry[]): Map<number, HistoryEntry[]> {
  const map = new Map<number, HistoryEntry[]>()
  for (let i = 0; i < steps.length; i++) {
    map.set(i, [])
  }

  // Count and index occurrences of reviewing offices (e.g. IDS Principal 1st & 2nd review)
  const officeStepIndices = new Map<string, number[]>()
  steps.forEach((s, idx) => {
    if (s.stage === 'review') {
      const officeName = OFFICE_LABEL[s.office]
      const list = officeStepIndices.get(officeName) ?? []
      list.push(idx)
      officeStepIndices.set(officeName, list)
    }
  })

  const officeUsage = new Map<string, number>()

  for (const entry of history) {
    let targetIndex = -1

    if (
      entry.action === 'submitted' ||
      entry.action === 'resubmitted' ||
      entry.action === 'checked_complete' ||
      entry.action === 'checked_incomplete'
    ) {
      targetIndex = 0
    } else if (entry.action === 'marked_ready' || entry.action === 'released') {
      targetIndex = steps.length - 1
    } else if (entry.action === 'sent_external' || entry.action === 'returned_external') {
      targetIndex = steps.length - 1
    } else if (entry.action === 'routed' && entry.office === OFFICE_LABEL.secretary) {
      targetIndex = 0
    } else {
      const matching = officeStepIndices.get(entry.office)
      if (matching && matching.length > 0) {
        if (matching.length === 1) {
          targetIndex = matching[0]
        } else {
          const used = officeUsage.get(entry.office) ?? 0
          targetIndex = matching[Math.min(used, matching.length - 1)]
          officeUsage.set(entry.office, used + 1)
        }
      } else {
        const idx = steps.findIndex(
          (s) => s.stage === 'review' && (OFFICE_LABEL[s.office] === entry.office || s.label?.includes(entry.office)),
        )
        targetIndex = idx >= 0 ? idx : steps.length - 1
      }
    }

    if (targetIndex >= 0 && targetIndex < steps.length) {
      map.get(targetIndex)!.push(entry)
    } else {
      map.get(0)!.push(entry)
    }
  }

  return map
}

/* ------------------------------------------------------------------------ */
/* Route progress with indented milestones                                  */
/* ------------------------------------------------------------------------ */

/**
 * Shows the offices the document passes through with all processing milestones
 * nested and indented directly beneath their corresponding reviewing stage.
 */
export function RouteProgress({ doc, db }: { doc: DocRecord; db?: Database }) {
  const type = db ? typeOf(db, doc) : undefined
  const requester = db ? userById(db, doc.requesterId) : undefined
  const steps = doc.route.length > 1 ? doc.route : buildRoute(doc.origin, type, requester?.role)
  const done = doc.status === 'released' || doc.status === 'ready'
  const historyByStep = useMemo(() => groupHistoryByStep(steps, doc.history), [steps, doc.history])

  const items = steps.map((s, i) => {
    const label =
      s.stage === 'check'
        ? 'Content & Completeness Check (College Secretary)'
        : s.stage === 'final'
          ? (doc.status === 'with_external' && doc.externalOffice
              ? `External Office: ${externalOfficeLabel(doc.externalOffice, db)}`
              : 'Release & Archive (College Secretary)')
          : s.label ?? OFFICE_LABEL[s.office]
    const help =
      s.stage === 'check'
        ? 'Automatic completeness check passed; the College Secretary verifies document content.'
        : s.stage === 'final'
          ? (doc.status === 'with_external' && doc.externalOffice
              ? `Transferred to ${externalOfficeLabel(doc.externalOffice, db)} for university processing.`
              : 'The College Secretary prepares and releases the signed document.')
          : OFFICE_HELP[s.office]
    let state: 'done' | 'current' | 'next' | 'returned' | 'rejected' = i < doc.routeIndex ? 'done' : i === doc.routeIndex ? 'current' : 'next'
    if (done) state = 'done'
    if (doc.status === 'returned' && i === doc.routeIndex) state = 'returned'
    if (doc.status === 'rejected' && i === doc.routeIndex) state = 'rejected'
    if (doc.status === 'with_external' && i === doc.routeIndex) state = 'current'
    return { key: `${s.office}-${i}`, label, help, state, milestones: historyByStep.get(i) ?? [] }
  })

  return (
    <ol className="relative grid gap-0" aria-label="Document route and history">
      {items.map((it, i) => {
        const last = i === items.length - 1
        return (
          <li key={it.key} className="relative flex gap-3.5 pb-6 last:pb-0">
            {!last && (
              <span
                className={cn(
                  'absolute left-[13px] top-7 bottom-0 w-0.5 rounded-full',
                  it.state === 'done' ? 'bg-brand-500' : 'bg-ink-200',
                )}
                aria-hidden
              />
            )}
            <span
              className={cn(
                'relative z-10 grid size-7 shrink-0 place-items-center rounded-full ring-4 ring-white shadow-xs',
                it.state === 'done' && 'bg-brand-600 text-white',
                it.state === 'current' && 'bg-white text-brand-700 ring-brand-100 outline-2 outline-brand-600',
                it.state === 'next' && 'bg-ink-100 text-ink-400',
                it.state === 'returned' && 'bg-danger-500 text-white',
                it.state === 'rejected' && 'bg-danger-600 text-white',
              )}
              aria-hidden
            >
              {it.state === 'done' ? (
                <Check className="size-3.5" strokeWidth={3} />
              ) : it.state === 'current' ? (
                <span className="relative flex size-2.5">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand-500 opacity-60" />
                  <span className="relative inline-flex size-2.5 rounded-full bg-brand-600" />
                </span>
              ) : it.state === 'returned' || it.state === 'rejected' ? (
                <AlertTriangle className="size-3.5" strokeWidth={2.5} />
              ) : (
                <CircleDot className="size-3.5" />
              )}
            </span>

            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={cn('text-sm font-semibold', it.state === 'next' ? 'text-ink-500' : 'text-ink-900')}>
                  {it.label}
                </p>
                {it.state === 'current' && (
                  <span className="rounded-full bg-brand-100 px-2 py-0.5 text-xs font-bold text-brand-800">
                    Now
                  </span>
                )}
                {it.state === 'returned' && (
                  <span className="rounded-full bg-danger-100 px-2 py-0.5 text-xs font-bold text-danger-700">
                    Returned here
                  </span>
                )}
                {it.state === 'rejected' && (
                  <span className="rounded-full bg-danger-100 px-2 py-0.5 text-xs font-bold text-danger-700">
                    Disapproved here
                  </span>
                )}
                {it.state === 'done' && (
                  <span className="text-xs font-medium text-brand-700">Completed</span>
                )}
              </div>
              <p className="mt-0.5 text-xs leading-snug text-ink-500">{it.help}</p>

              {/* Indented Milestones sub-timeline under this route step */}
              {(it.milestones.length > 0 || it.state === 'current') && (
                <div className="mt-3 ml-2 sm:ml-3 rounded-xl bg-ink-50/70 p-3.5 ring-1 ring-inset ring-ink-100">
                  <div className="relative">
                    {it.milestones.map((m, mIdx) => {
                      const isLast = mIdx === it.milestones.length - 1 && it.state !== 'current'
                      const isReturned = m.action === 'returned' || m.action === 'checked_incomplete' || m.action === 'rejected'
                      return (
                        <div key={m.id} className="relative flex gap-3 pb-3.5 last:pb-0">
                          {/* Sub-timeline connecting line between milestones */}
                          {!isLast && (
                            <span
                              className={cn(
                                'absolute left-[9px] top-5 bottom-0 w-0.5 rounded-full',
                                isReturned ? 'bg-danger-200' : 'bg-brand-200',
                              )}
                              aria-hidden
                            />
                          )}

                          {/* Milestone checkmark / status node */}
                          <span
                            className={cn(
                              'relative z-10 grid size-5 shrink-0 place-items-center rounded-full ring-2 ring-white shadow-xs',
                              isReturned
                                ? 'bg-danger-600 text-white'
                                : 'bg-brand-600 text-white',
                            )}
                            aria-hidden
                          >
                            {isReturned ? (
                              <RotateCcw className="size-2.5" strokeWidth={3} />
                            ) : (
                              <Check className="size-2.5" strokeWidth={3} />
                            )}
                          </span>

                          <div className="min-w-0 flex-1 pt-0.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                              <p className="text-xs font-bold text-ink-900 leading-tight">{historyTitle(m)}</p>
                              <time dateTime={m.at} className="text-[11px] font-medium text-ink-500 whitespace-nowrap" title={formatDateTime(m.at)}>
                                {formatDateTime(m.at)}
                              </time>
                            </div>
                            <p className="mt-0.5 text-[11px] text-ink-500">
                              Recorded by <span className="font-semibold text-ink-700">{m.actorName}</span>
                              {m.office !== 'Requester' ? ` · ${m.office}` : ''}
                              {m.revision > 0 ? (
                                <span className="ml-1.5 inline-block rounded bg-ink-200/80 px-1 py-0.2 text-[10px] font-semibold text-ink-700">
                                  {revisionLabel(m.revision)}
                                </span>
                              ) : null}
                            </p>
                            {m.remarks && (
                              <blockquote className="mt-1.5 rounded-lg bg-white p-2.5 text-xs leading-relaxed text-ink-700 shadow-xs ring-1 ring-inset ring-ink-200/70">
                                <span className="font-semibold text-ink-600">Remarks: </span>
                                {m.remarks}
                              </blockquote>
                            )}
                          </div>
                        </div>
                      )
                    })}

                    {/* If step is currently active awaiting action, show pulsing sub-node at end of sub-timeline */}
                    {it.state === 'current' && (
                      <div className={cn('relative flex gap-3', it.milestones.length > 0 && 'pt-2')}>
                        <span
                          className="relative z-10 grid size-5 shrink-0 place-items-center rounded-full bg-brand-50 ring-2 ring-brand-400 shadow-xs"
                          aria-hidden
                        >
                          <span className="relative flex size-2">
                            <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand-500 opacity-60" />
                            <span className="relative inline-flex size-2 rounded-full bg-brand-600" />
                          </span>
                        </span>
                        <div className="min-w-0 flex-1 pt-0.5">
                          <p className="text-xs font-semibold text-brand-900">
                            {doc.status === 'with_external'
                              ? `Currently with ${doc.externalOffice ? externalOfficeLabel(doc.externalOffice, db) : 'External Office'}`
                              : 'Currently under review at this office'}
                          </p>
                          <p className="text-[11px] text-ink-500">
                            {doc.status === 'with_external'
                              ? 'Awaiting recorded return from external university office'
                              : 'Awaiting recorded review decision or release action'}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/* ------------------------------------------------------------------------ */
/* Processing history (Flat chronological view)                              */
/* ------------------------------------------------------------------------ */

export function ProcessingHistory({ doc }: { doc: DocRecord }) {
  const entries = [...doc.history].reverse()
  return (
    <ol className="relative space-y-5 before:absolute before:left-[5px] before:top-2 before:h-[calc(100%-16px)] before:w-px before:bg-ink-200">
      {entries.map((e, i) => (
        <li key={e.id} className="relative pl-7" style={{ animationDelay: `${i * 30}ms` }}>
          <span className={cn('absolute left-0 top-1.5 size-[11px] rounded-full ring-4 ring-white', dotTone[historyTone(e)])} aria-hidden />
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <p className="text-sm font-semibold text-ink-900">{historyTitle(e)}</p>
            <time dateTime={e.at} className="text-xs text-ink-500" title={formatDateTime(e.at)}>
              {formatDateTime(e.at)}
            </time>
          </div>
          <p className="mt-0.5 text-xs text-ink-500">
            Recorded by {e.actorName}
            {e.office !== 'Requester' ? ` · ${e.office}` : ''}
            {e.revision > 0 ? ` · ${revisionLabel(e.revision)}` : ''}
          </p>
          {e.remarks && (
            <blockquote className="mt-2 rounded-lg bg-ink-50 px-3 py-2 text-sm leading-relaxed text-ink-700 ring-1 ring-inset ring-ink-100">
              {e.remarks}
            </blockquote>
          )}
        </li>
      ))}
    </ol>
  )
}

/* ------------------------------------------------------------------------ */
/* Attachments (REQ-REC-6, REQ-REL-4)                                        */
/* ------------------------------------------------------------------------ */


export function AttachmentList({ db, doc }: { db: Database; doc: DocRecord }) {
  const user = useUser()
  const toast = useToast()
  const [selectedAttachId, setSelectedAttachId] = useState<string | undefined>()
  const [isPreviewOpen, setIsPreviewOpen] = useState(false)
  const type = typeOf(db, doc)
  const byRev = new Map<number, Attachment[]>()
  for (const a of doc.attachments) byRev.set(a.revision, [...(byRev.get(a.revision) ?? []), a])
  const revs = [...byRev.keys()].sort((a, b) => b - a)
  if (doc.attachments.length === 0) return <p className="text-sm text-ink-500">No files are attached to this request.</p>

  const handleAttachmentDownload = async (a: Attachment) => {
    const res = await downloadPermittedDocument(user, doc, a, type?.name)
    if (!res.success) {
      toast.error('Download Blocked', res.error || 'You do not have permission to download this document.')
    } else {
      toast.info('Document Downloaded', `Retrieved ${a.name} under verified permissions.`)
    }
  }

  const handleCopyLink = (a: Attachment) => {
    try {
      const linkInfo = generateNonPublicSecureLink(doc, user, a.id)
      navigator.clipboard.writeText(linkInfo.url)
      toast.success(
        'Non-Public Secure Link Copied',
        `Authenticated token link copied (valid for ${linkInfo.expiresInMinutes} mins). Recipient must have permission to open this record.`,
      )
    } catch (err: unknown) {
      toast.error('Unable to Copy Link', err instanceof Error ? err.message : 'Permission check failed.')
    }
  }

  return (
    <div className="space-y-5">
      {revs.map((rev) => (
        <div key={rev}>
          {revs.length > 1 && (
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">
              {rev === doc.revision ? `Latest files (${revisionLabel(rev)})` : `Earlier files (${revisionLabel(rev)})`}
            </p>
          )}
          <ul className="divide-y divide-ink-100 overflow-hidden rounded-lg ring-1 ring-ink-100">
            {byRev.get(rev)!.map((a) => {
              const req = type?.requirements.find((r) => r.id === a.requirementId)
              return (
                <li key={a.id} className="flex items-center gap-3 bg-white px-3 py-2.5">
                  <span
                    className={cn(
                      'grid size-9 shrink-0 place-items-center rounded-lg',
                      a.isSignedCopy ? 'bg-success-50 text-success-600' : 'bg-brand-50 text-brand-600',
                    )}
                  >
                    {a.isSignedCopy ? <FileCheck2 className="size-4" aria-hidden /> : <FileText className="size-4" aria-hidden />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-ink-900">{a.name}</p>
                      {a.isSignedCopy && (
                        <Badge tone="success" dot={false}>
                          Final Signed Copy
                        </Badge>
                      )}
                      {user.role !== 'student' && <span className="inline-flex items-center gap-1 rounded bg-ink-50 px-2 py-0.5 text-[10px] font-semibold text-ink-600 ring-1 ring-inset ring-ink-200">
                        <Lock className="size-2.5 text-ink-500" /> Non-Public Protected
                      </span>}
                    </div>
                    <p className="truncate text-xs text-ink-500">
                      {a.isSignedCopy ? 'Scanned signed document attached upon release' : (req ? req.label : 'Additional file')} · {formatSize(a.sizeKb)} · added {timeAgo(a.uploadedAt)} by {a.uploadedBy}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {user.role !== 'student' && <Tooltip content="Copy authenticated non-public link (15-min token)">
                      <button
                        type="button"
                        onClick={() => handleCopyLink(a)}
                        className="inline-flex items-center gap-1 rounded-lg bg-ink-50 p-1.5 text-xs font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 transition-colors"
                        aria-label={`Copy secure non-public link for ${a.name}`}
                      >
                        <Link2 className="size-3.5 text-brand-600" aria-hidden />
                      </button>
                    </Tooltip>}
                    <Tooltip content="Preview this document on screen">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAttachId(a.id)
                          setIsPreviewOpen(true)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 transition-colors"
                        aria-label="Preview this document on screen"
                      >
                        <Eye className="size-3.5 text-brand-600" aria-hidden /> Preview
                      </button>
                    </Tooltip>
                    <Tooltip content="Download permitted copy (Permission Verified)">
                      <button
                        type="button"
                        onClick={() => handleAttachmentDownload(a)}
                        className="inline-flex items-center gap-1 rounded-lg bg-ink-50 p-1.5 text-xs font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 transition-colors"
                        aria-label={`Download ${a.name}`}
                      >
                        <Download className="size-3.5" aria-hidden />
                      </button>
                    </Tooltip>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ))}

      {isPreviewOpen && (
        <DocumentPreviewModal
          open={isPreviewOpen}
          onClose={() => setIsPreviewOpen(false)}
          doc={doc}
          db={db}
          initialAttachmentId={selectedAttachId}
        />
      )}
    </div>
  )
}

export function formatSize(kb: number) {
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`
}

export function AttachmentCount({ doc }: { doc: DocRecord }) {
  const n = doc.attachments.filter((a) => a.revision === doc.revision).length
  return (
    <span className="inline-flex items-center gap-1 text-xs text-ink-500">
      <Paperclip className="size-3.5" aria-hidden /> {plural(n, 'file')}
    </span>
  )
}

export function WaitingTime({ doc }: { doc: DocRecord }) {
  const d = daysWaiting(doc)
  return (
    <span className="inline-flex items-center gap-1 text-xs text-ink-500">
      <Clock className="size-3.5" aria-hidden />
      {d === 0 ? 'Arrived today' : `Waiting ${plural(d, 'day')}`}
    </span>
  )
}
