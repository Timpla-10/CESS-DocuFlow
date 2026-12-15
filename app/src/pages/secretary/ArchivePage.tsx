import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Files,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  Search,
  SearchX,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useUser } from '../../app/session'
import {
  DocumentPreviewModal,
  formatSize,
} from '../../components/documents'
import {
  FilterDateField,
  FilterSearchInput,
  FilterSelectField,
  FilterTextField,
  SearchFilterBar,
} from '../../components/SearchFilterBar'
import { useToast } from '../../components/Toast'
import {
  Avatar,
  Badge,
  Button,
  Callout,
  EmptyState,
  PageHeader,
  cn,
} from '../../components/ui'
import {
  UNIT_SCHOOL_LABEL,
  controlNumber,
  currentFiscalYear,
  docAcademicYear,
  downloadGeneratedPdf,
  formatUnitLabel,
  revisionLabel,
} from '../../content/language'
import { typeOf, userById } from '../../data/selectors'
import { api, useDb } from '../../data/store'
import type { Database, DocRecord, DocumentType } from '../../data/types'
import { formatDate, formatDateTime, plural, timeAgo } from '../../lib/time'

type ArchiveLayoutMode = 'grid' | 'list'
type ArchiveGroupMode = 'folders' | 'all'
type ArchiveSortMode = 'newest' | 'oldest' | 'alpha'
type FolderFilterMode = 'all' | 'populated'

const VIEW_MODE_STORAGE_KEY = 'cess_docuflow_archive_view_mode'

const EMPTY_YEAR_TITLE = 'No Archived Documents Yet'
const EMPTY_YEAR_MESSAGE =
  'There are currently no permanently archived documents for this academic year. Archived documents will automatically appear here once they are processed and transferred to the Archive Vault.'
const EMPTY_VAULT_MESSAGE =
  'There are currently no permanently archived documents in the Archive Vault. Archived documents will automatically appear here once they are processed and transferred to the Archive Vault.'

function getInitialViewMode(): ArchiveLayoutMode {
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)
    if (saved === 'grid' || saved === 'list') return saved
  } catch {
    // Ignore storage errors
  }
  return 'grid'
}

function docTotalSizeKb(doc: DocRecord): number {
  return doc.attachments.reduce((acc, a) => acc + Math.max(0, Number(a.sizeKb) || 0), 0)
}

function docArchivedAt(doc: DocRecord): string {
  return doc.archivedAt ?? doc.release?.at ?? doc.updatedAt
}

function docArchivedBy(doc: DocRecord): string {
  if (doc.archivedBy?.trim()) return doc.archivedBy.trim()
  if (doc.release?.recordedBy?.trim()) return doc.release.recordedBy.trim()
  const archivedEntry = [...doc.history]
    .reverse()
    .find(
      (h) =>
        h.action === 'released' ||
        h.action === 'rejected' ||
        h.remarks?.toLowerCase().includes('archive'),
    )
  if (archivedEntry?.actorName && archivedEntry.actorName !== 'System') {
    return archivedEntry.actorName
  }
  return 'College Secretary'
}

function docRequestingOffice(db: Database, doc: DocRecord): string {
  const requester = userById(db, doc.requesterId)
  const dept = (requester?.department || doc.requesterDepartment || '').trim()
  if (dept) return dept
  return formatUnitLabel(doc.origin)
}

function docRequesterName(db: Database, doc: DocRecord): string {
  const requester = userById(db, doc.requesterId)
  return requester?.name || doc.requesterName || 'Unknown'
}

function docRequesterRoleLabel(db: Database, doc: DocRecord): string {
  const requester = userById(db, doc.requesterId)
  const role = requester?.role ?? doc.requesterRole
  if (role === 'student') return 'Student'
  if (role === 'faculty') return 'Faculty Member'
  return role ? role.replace(/_/g, ' ') : 'Requester'
}

export function ArchivePage() {
  const user = useUser()
  const db = useDb()
  const toast = useToast()

  // Core Explorer State
  const [viewMode, setViewModeState] = useState<ArchiveLayoutMode>(getInitialViewMode)
  const [groupMode, setGroupMode] = useState<ArchiveGroupMode>('folders')
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(null)
  const [folderFilter, setFolderFilter] = useState<FolderFilterMode>('all')
  const [previewDoc, setPreviewDoc] = useState<DocRecord | null>(null)

  // Search & Filter State
  const [selectedAcademicYear, setSelectedAcademicYear] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [originFilter, setOriginFilter] = useState<'' | 'CESS' | 'IDS'>('')
  const [recordStatusFilter, setRecordStatusFilter] = useState<'all' | 'released' | 'rejected'>('all')
  const [requestingOfficeFilter, setRequestingOfficeFilter] = useState('')
  const [controlNumberFilter, setControlNumberFilter] = useState('')
  const [archivedByFilter, setArchivedByFilter] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortOrder, setSortOrder] = useState<ArchiveSortMode>('newest')

  useEffect(() => {
    void api.refreshDocumentCatalog()
    void api.refreshDocuments(user).catch(() => undefined)
  }, [user])

  const setViewMode = (mode: ArchiveLayoutMode) => {
    setViewModeState(mode)
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode)
    } catch {
      // Ignore storage errors
    }
  }

  // Strictly deduplicate archived database records by document ID so counts & storage totals never double-count
  const allArchivedDocs = useMemo(() => {
    const unique = new Map<string, DocRecord>()
    for (const d of db.documents) {
      if (d.archived || d.status === 'rejected' || d.status === 'released') {
        unique.set(d.id, d)
      }
    }
    return Array.from(unique.values())
  }, [db.documents])

  const archivedDocs = useMemo(
    () =>
      allArchivedDocs.filter((d) => {
        if (recordStatusFilter === 'released') {
          return d.status === 'released' || (d.archived && d.status !== 'rejected')
        }
        if (recordStatusFilter === 'rejected') return d.status === 'rejected'
        return true
      }),
    [allArchivedDocs, recordStatusFilter],
  )

  // Available Academic Years in the Archive Vault (newest first)
  const availableAcademicYears = useMemo(() => {
    const years = new Set<string>()
    years.add(currentFiscalYear())
    years.add('2026-2027')
    years.add('2025-2026')
    years.add('2024-2025')
    for (const d of allArchivedDocs) {
      years.add(docAcademicYear(d))
    }
    return Array.from(years).sort().reverse()
  }, [allArchivedDocs])

  // Real requesting offices & archivists derived from actual database records
  const availableRequestingOffices = useMemo(() => {
    const offices = new Set<string>([
      UNIT_SCHOOL_LABEL.CESS,
      UNIT_SCHOOL_LABEL.IDS,
    ])
    for (const d of allArchivedDocs) {
      offices.add(docRequestingOffice(db, d))
    }
    return Array.from(offices).sort((a, b) => a.localeCompare(b))
  }, [allArchivedDocs, db])

  const availableArchivists = useMemo(() => {
    const archivists = new Set<string>()
    for (const d of allArchivedDocs) {
      archivists.add(docArchivedBy(d))
    }
    if (archivists.size === 0) {
      archivists.add('College Secretary')
    }
    return Array.from(archivists).sort((a, b) => a.localeCompare(b))
  }, [allArchivedDocs])

  const hasDateFilter = !!(dateFrom || dateTo)
  const hasAdvancedMetadataFilter = !!(
    requestingOfficeFilter ||
    controlNumberFilter.trim() ||
    archivedByFilter ||
    hasDateFilter
  )

  const hasSearchOrFilter = !!(
    searchQuery.trim() ||
    originFilter ||
    recordStatusFilter !== 'all' ||
    hasAdvancedMetadataFilter
  )

  // Filter and sort archived documents (all filters combine cleanly with Search Vault)
  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const ctrlQ = controlNumberFilter.trim().toLowerCase()
    const officeQ = requestingOfficeFilter.trim().toLowerCase()
    const archivistQ = archivedByFilter.trim().toLowerCase()
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null

    return archivedDocs
      .filter((d) => {
        if (selectedAcademicYear && selectedAcademicYear !== 'all' && docAcademicYear(d) !== selectedAcademicYear) {
          return false
        }
        if (selectedTypeId && d.typeId !== selectedTypeId) return false
        if (originFilter && d.origin !== originFilter) return false

        if (officeQ) {
          const officeLabel = docRequestingOffice(db, d).toLowerCase()
          const unitLabel = formatUnitLabel(d.origin).toLowerCase()
          if (officeLabel !== officeQ && unitLabel !== officeQ) return false
        }

        if (ctrlQ) {
          const fullCtrl = controlNumber(d).toLowerCase()
          const baseCtrl = (d.controlBase || '').toLowerCase()
          if (!fullCtrl.includes(ctrlQ) && !baseCtrl.includes(ctrlQ)) return false
        }

        if (archivistQ && docArchivedBy(d).toLowerCase() !== archivistQ) {
          return false
        }

        if (fromMs !== null || toMs !== null) {
          const archivedMs = new Date(docArchivedAt(d)).getTime()
          if (Number.isNaN(archivedMs)) return false
          if (fromMs !== null && archivedMs < fromMs) return false
          if (toMs !== null && archivedMs > toMs) return false
        }

        if (!q) return true
        const docType = typeOf(db, d)
        const hay = [
          controlNumber(d),
          d.title,
          d.description,
          docType?.name,
          docRequesterName(db, d),
          docRequestingOffice(db, d),
          docArchivedBy(d),
          d.release?.receivedBy,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(q)
      })
      .sort((a, b) => {
        if (sortOrder === 'alpha') {
          return a.title.localeCompare(b.title)
        }
        const aTime = new Date(docArchivedAt(a)).getTime()
        const bTime = new Date(docArchivedAt(b)).getTime()
        return sortOrder === 'newest' ? bTime - aTime : aTime - bTime
      })
  }, [
    archivedDocs,
    selectedAcademicYear,
    selectedTypeId,
    originFilter,
    requestingOfficeFilter,
    controlNumberFilter,
    archivedByFilter,
    dateFrom,
    dateTo,
    searchQuery,
    sortOrder,
    db,
  ])

  // Documents belonging to the currently opened Academic Year cabinet (for clean empty-state checks)
  const docsInSelectedYear = useMemo(() => {
    if (!selectedAcademicYear || selectedAcademicYear === 'all') return archivedDocs
    return archivedDocs.filter((d) => docAcademicYear(d) === selectedAcademicYear)
  }, [archivedDocs, selectedAcademicYear])

  // Build Category Folder summaries from deduplicated archived records
  const categoryFolders = useMemo(() => {
    const folders = db.documentTypes.map((docType) => {
      const docsInFolder = archivedDocs
        .filter((d) => !selectedAcademicYear || selectedAcademicYear === 'all' || docAcademicYear(d) === selectedAcademicYear)
        .filter((d) => d.typeId === docType.id)
        .filter((d) => (!originFilter ? true : d.origin === originFilter))
        .sort(
          (a, b) =>
            new Date(docArchivedAt(b)).getTime() -
            new Date(docArchivedAt(a)).getTime(),
        )
      const totalSizeKb = docsInFolder.reduce((sum, d) => sum + docTotalSizeKb(d), 0)
      const latestDoc = docsInFolder[0] ?? null
      return {
        docType,
        docs: docsInFolder,
        count: docsInFolder.length,
        totalSizeKb,
        latestArchivedAt: latestDoc ? docArchivedAt(latestDoc) : null,
      }
    })

    // Sort populated folders first (by count desc, then latest archived date), then alphabetical
    return folders.sort((a, b) => {
      if (a.count > 0 && b.count === 0) return -1
      if (a.count === 0 && b.count > 0) return 1
      if (a.count !== b.count) return b.count - a.count
      if (a.latestArchivedAt && b.latestArchivedAt) {
        return (
          new Date(b.latestArchivedAt).getTime() -
          new Date(a.latestArchivedAt).getTime()
        )
      }
      return a.docType.name.localeCompare(b.docType.name)
    })
  }, [db.documentTypes, archivedDocs, selectedAcademicYear, originFilter])

  const populatedFolderCount = useMemo(
    () => categoryFolders.filter((f) => f.count > 0).length,
    [categoryFolders],
  )

  const visibleFolders = useMemo(
    () =>
      folderFilter === 'populated'
        ? categoryFolders.filter((f) => f.count > 0)
        : categoryFolders,
    [categoryFolders, folderFilter],
  )

  const selectedFolder = useMemo(
    () =>
      selectedTypeId
        ? categoryFolders.find((f) => f.docType.id === selectedTypeId) ?? null
        : null,
    [categoryFolders, selectedTypeId],
  )

  // Deduplicated storage total across ALL academic years (Institutional Repository)
  const totalVaultSizeKb = useMemo(
    () => allArchivedDocs.reduce((sum, d) => sum + docTotalSizeKb(d), 0),
    [allArchivedDocs],
  )

  const advancedActiveCount =
    (hasDateFilter ? 1 : 0) +
    (selectedTypeId ? 1 : 0) +
    (requestingOfficeFilter ? 1 : 0) +
    (controlNumberFilter.trim() ? 1 : 0) +
    (archivedByFilter ? 1 : 0) +
    (selectedAcademicYear && selectedAcademicYear !== 'all' ? 1 : 0) +
    (sortOrder !== 'newest' ? 1 : 0)

  const clearAdvancedFilters = () => {
    setDateFrom('')
    setDateTo('')
    setSelectedTypeId(null)
    setRequestingOfficeFilter('')
    setControlNumberFilter('')
    setArchivedByFilter('')
    setSortOrder('newest')
    if (groupMode === 'all') {
      setSelectedAcademicYear('all')
    } else {
      setSelectedAcademicYear(null)
    }
  }

  const clearAllFilters = () => {
    setSearchQuery('')
    setOriginFilter('')
    setRecordStatusFilter('all')
    setRequestingOfficeFilter('')
    setControlNumberFilter('')
    setArchivedByFilter('')
    setDateFrom('')
    setDateTo('')
    setSortOrder('newest')
    setSelectedTypeId(null)
    if (groupMode === 'all') {
      setSelectedAcademicYear('all')
    }
  }

  const openInstitutionalRepository = () => {
    setSelectedTypeId(null)
    setSelectedAcademicYear('all')
    setSearchQuery('')
    setOriginFilter('')
    setRecordStatusFilter('all')
    setRequestingOfficeFilter('')
    setControlNumberFilter('')
    setArchivedByFilter('')
    setDateFrom('')
    setDateTo('')
    setGroupMode('all')
  }

  const handleDownloadDoc = (doc: DocRecord) => {
    const docType = typeOf(db, doc)
    const signedAttachment =
      doc.attachments.find((a) => a.isSignedCopy) ?? doc.attachments[0]

    const fileName = signedAttachment
      ? signedAttachment.name
      : `${controlNumber(doc)}_Archived_Copy.pdf`

    downloadGeneratedPdf(fileName, `Official Archived Record: ${doc.title}`, [
      `Control Number: ${controlNumber(doc)}`,
      `Document Title: ${doc.title}`,
      `Document Category: ${docType?.name ?? doc.typeId}`,
      `Requesting Office: ${docRequestingOffice(db, doc)}`,
      `Unit of Origin: ${formatUnitLabel(doc.origin)}`,
      `Requester: ${docRequesterName(db, doc)}`,
      `Submitted Date: ${formatDateTime(doc.submittedAt)}`,
      `Date Archived: ${formatDateTime(docArchivedAt(doc))}`,
      `Archived By: ${docArchivedBy(doc)}`,
      `Claimed / Received By: ${doc.release?.receivedBy ?? docRequesterName(db, doc)}`,
      `Signed Copy File: ${signedAttachment?.name ?? 'Standard Electronic Filing'}`,
      `Revision: ${revisionLabel(doc.revision)}`,
      '',
      'CERTIFICATION OF INSTITUTIONAL ARCHIVE:',
      'This document has completed all required college reviews and is permanently',
      'retained in the CESS DocuFlow Archive Vault for compliance and audit.',
    ])

    toast.info('Archived PDF Downloaded', `Downloaded ${fileName}.`)
  }

  // Root Folders view vs. Flat / Active-Filter results view
  const showRootFoldersView =
    groupMode === 'folders' && !selectedTypeId && !hasSearchOrFilter

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Compliance & Audit Vault"
        title="College Document Archive"
        description="Completed and released documents permanently retained for institutional auditing, accreditation compliance, and academic records."
      />

      <Callout
        tone="brand"
        icon={ShieldCheck}
        title="Archived Records are Permanent and Viewable In-App"
      >
        Documents in the archive cannot be altered or hard-deleted. Browse by Academic Year
        cabinet or category folder, switch between Grid and List views, or open any record to
        inspect its signed copy in the{' '}
        <span className="font-semibold text-brand-900">In-App Document Previewer</span>{' '}
        without downloading.
      </Callout>

      {/* Main File Explorer Container */}
      <div className="overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-ink-100">
        {/* Top Explorer Navigation & View Mode Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 bg-ink-50/50 px-5 py-3.5 sm:px-6">
          {/* Left: Breadcrumb Navigation */}
          <nav aria-label="Archive folder breadcrumb" className="flex flex-wrap items-center gap-1.5 text-sm">
            <button
              type="button"
              onClick={() => {
                setSelectedTypeId(null)
                setSelectedAcademicYear(null)
                setGroupMode('folders')
              }}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm',
                !selectedAcademicYear && !selectedTypeId && groupMode === 'folders'
                  ? 'bg-brand-600 text-white shadow-xs'
                  : 'text-ink-700 hover:bg-ink-100 hover:text-brand-800',
              )}
            >
              <Home className="size-3.5 shrink-0" aria-hidden />
              <span>Archive Vault</span>
            </button>

            {selectedAcademicYear && (groupMode === 'folders' || selectedAcademicYear !== 'all') && (
              <>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTypeId(null)
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors sm:text-sm',
                    !selectedFolder && groupMode === 'folders'
                      ? 'bg-brand-50 text-brand-900 ring-1 ring-inset ring-brand-200'
                      : 'text-ink-700 hover:bg-ink-100 hover:text-brand-800',
                  )}
                >
                  <Calendar className="size-3.5 shrink-0 text-brand-600" aria-hidden />
                  <span>
                    {selectedAcademicYear === 'all'
                      ? 'Institutional Repository'
                      : `AY ${selectedAcademicYear}`}
                  </span>
                </button>
              </>
            )}

            {selectedFolder && (
              <>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden />
                <span className="inline-flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-bold text-brand-900 ring-1 ring-inset ring-brand-200 sm:text-sm">
                  <FolderOpen className="size-4 shrink-0 text-warning-600" aria-hidden />
                  <span className="max-w-[220px] truncate sm:max-w-xs">
                    {selectedFolder.docType.name}
                  </span>
                  <span className="rounded-full bg-brand-100 px-2 py-0.5 text-xs font-bold text-brand-800 tabular-nums">
                    {selectedFolder.count}
                  </span>
                </span>
              </>
            )}

            {!selectedFolder && groupMode === 'all' && (
              <>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden />
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-bold text-brand-900 ring-1 ring-inset ring-brand-200 sm:text-sm">
                  <Files className="size-4 shrink-0 text-brand-700" aria-hidden />
                  <span>
                    {selectedAcademicYear && selectedAcademicYear !== 'all'
                      ? `AY ${selectedAcademicYear} Files`
                      : 'Institutional Repository'}
                  </span>
                </span>
              </>
            )}

            {!selectedFolder && hasSearchOrFilter && (
              <>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden />
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-100/80 px-3 py-1.5 text-xs font-bold text-warning-700 ring-1 ring-inset ring-amber-300">
                  <Search className="size-3.5 shrink-0" aria-hidden />
                  <span>Filtered Results ({filteredDocs.length})</span>
                </span>
              </>
            )}
          </nav>

          {/* Right: Organization Mode Switcher + Grid/List View Toggle */}
          <div className="flex flex-wrap items-center gap-2.5">
            {selectedFolder && (
              <Button
                variant="secondary"
                size="sm"
                icon={ArrowLeft}
                onClick={() => setSelectedTypeId(null)}
              >
                Leave Folder
              </Button>
            )}

            {/* Folder Explorer vs Flat All Files Switcher */}
            <div
              role="group"
              aria-label="Archive organization mode"
              className="inline-flex items-center rounded-xl bg-ink-100/80 p-1 ring-1 ring-inset ring-ink-200/70"
            >
              <button
                type="button"
                onClick={() => {
                  setGroupMode('folders')
                  if (selectedAcademicYear === 'all' && !selectedTypeId) {
                    setSelectedAcademicYear(null)
                  }
                }}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                  groupMode === 'folders'
                    ? 'bg-white text-brand-800 shadow-xs ring-1 ring-ink-200'
                    : 'text-ink-600 hover:text-ink-900',
                )}
              >
                <Folder className="size-3.5" aria-hidden />
                <span>Folders</span>
              </button>
              <button
                type="button"
                onClick={openInstitutionalRepository}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                  groupMode === 'all' && !selectedTypeId
                    ? 'bg-white text-brand-800 shadow-xs ring-1 ring-ink-200'
                    : 'text-ink-600 hover:text-ink-900',
                )}
              >
                <Files className="size-3.5" aria-hidden />
                <span>View All Files</span>
              </button>
            </div>

            {/* Grid vs List Segmented Toggle */}
            <div
              role="group"
              aria-label="File layout view mode"
              className="inline-flex items-center rounded-xl bg-ink-100/80 p-1 ring-1 ring-inset ring-ink-200/70"
            >
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                  viewMode === 'grid'
                    ? 'bg-brand-600 text-white shadow-xs'
                    : 'text-ink-600 hover:text-ink-900',
                )}
                title="Grid View (Card layout)"
                aria-pressed={viewMode === 'grid'}
              >
                <LayoutGrid className="size-3.5" aria-hidden />
                <span>Grid</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                  viewMode === 'list'
                    ? 'bg-brand-600 text-white shadow-xs'
                    : 'text-ink-600 hover:text-ink-900',
                )}
                title="List View (High-density audit table)"
                aria-pressed={viewMode === 'list'}
              >
                <List className="size-3.5" aria-hidden />
                <span>List</span>
              </button>
            </div>
          </div>
        </div>

        {/* Compact Search & Quick Filter Toolbar with Enhanced Expandable Advanced Filters */}
        <SearchFilterBar
          variant="embedded"
          advancedActiveCount={advancedActiveCount}
          onClearAdvanced={clearAdvancedFilters}
          hasActiveFilters={Boolean(
            hasSearchOrFilter ||
              selectedTypeId ||
              sortOrder !== 'newest' ||
              (groupMode === 'all' && selectedAcademicYear && selectedAcademicYear !== 'all'),
          )}
          onReset={clearAllFilters}
          advancedFilters={
            <>
              <FilterSelectField
                label="Academic Year"
                value={selectedAcademicYear ?? 'all'}
                onChange={(val) => setSelectedAcademicYear(val === 'all' ? (groupMode === 'all' ? 'all' : null) : val)}
              >
                <option value="all">All Academic Years</option>
                {availableAcademicYears.map((ay) => (
                  <option key={ay} value={ay}>
                    AY {ay}
                  </option>
                ))}
              </FilterSelectField>

              <FilterSelectField
                label="Document Type"
                size="lg"
                value={selectedTypeId ?? ''}
                onChange={(val) => setSelectedTypeId(val ? val : null)}
              >
                <option value="">All Document Types</option>
                {categoryFolders.map((f) => (
                  <option key={f.docType.id} value={f.docType.id}>
                    {f.count > 0 ? `${f.docType.name} (${f.count})` : f.docType.name}
                  </option>
                ))}
              </FilterSelectField>

              <FilterSelectField
                label="Requesting Office"
                size="lg"
                value={requestingOfficeFilter}
                onChange={setRequestingOfficeFilter}
              >
                <option value="">All Requesting Offices</option>
                {availableRequestingOffices.map((office) => (
                  <option key={office} value={office}>
                    {office}
                  </option>
                ))}
              </FilterSelectField>

              <FilterTextField
                id="archive-control-number"
                label="Document Control Number"
                value={controlNumberFilter}
                onChange={setControlNumberFilter}
                placeholder="e.g. MSU-CESS-2026-0001"
              />

              <FilterSelectField
                label="Archived By"
                value={archivedByFilter}
                onChange={setArchivedByFilter}
              >
                <option value="">All Archivists</option>
                {availableArchivists.map((actor) => (
                  <option key={actor} value={actor}>
                    {actor}
                  </option>
                ))}
              </FilterSelectField>

              <FilterDateField
                label="Date Archived (From)"
                value={dateFrom}
                onChange={setDateFrom}
              />

              <FilterDateField
                label="Date Archived (To)"
                value={dateTo}
                onChange={setDateTo}
              />

              <FilterSelectField
                label="Order by Date"
                value={sortOrder}
                onChange={(val) => setSortOrder(val as ArchiveSortMode)}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="alpha">Alphabetical (A–Z)</option>
              </FilterSelectField>
            </>
          }
          footer={
            <p className="border-t border-ink-100 pt-3 text-xs font-medium text-ink-600">
              {allArchivedDocs.length === 0 && !hasSearchOrFilter && !selectedTypeId ? (
                <span>
                  Archive Vault ready — permanently archived records will appear here automatically once processed.
                </span>
              ) : (
                <>
                  Showing{' '}
                  <span className="font-bold text-ink-900 tabular-nums">{filteredDocs.length}</span> of{' '}
                  <span className="font-bold text-ink-900 tabular-nums">{allArchivedDocs.length}</span>{' '}
                  permanently archived {allArchivedDocs.length === 1 ? 'record' : 'records'}
                </>
              )}
            </p>
          }
        >
          <FilterSearchInput
            id="archive-search"
            label="Search Vault"
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search title, control no., requester, office…"
          />

          <FilterSelectField
            label="Origin / Unit"
            size="md"
            value={originFilter}
            onChange={(val) => setOriginFilter(val as '' | 'CESS' | 'IDS')}
          >
            <option value="">All Units</option>
            <option value="CESS">{UNIT_SCHOOL_LABEL.CESS}</option>
            <option value="IDS">{UNIT_SCHOOL_LABEL.IDS}</option>
          </FilterSelectField>

          <FilterSelectField
            label="Outcome"
            size="md"
            value={recordStatusFilter}
            onChange={(val) => setRecordStatusFilter(val as 'all' | 'released' | 'rejected')}
          >
            <option value="all">All Records</option>
            <option value="released">Released &amp; Audited</option>
            <option value="rejected">Disapproved / Rejected</option>
          </FilterSelectField>
        </SearchFilterBar>

        {/* ================================================================ */}
        {/* 1. INSIDE FOLDER VIEW (DRILL-DOWN BANNER & FILES)                */}
        {/* ================================================================ */}
        {selectedFolder && (
          <div className="space-y-6 p-5 sm:p-6">
            {/* Folder Metadata & Retention Policy Banner */}
            <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl bg-brand-50/70 p-5 ring-1 ring-inset ring-brand-200">
              <div className="flex min-w-0 items-start gap-4">
                <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-amber-100 text-warning-700 ring-1 ring-inset ring-amber-300 shadow-xs">
                  <FolderOpen className="size-6" aria-hidden />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-extrabold text-brand-900">
                      {selectedFolder.docType.name}
                    </h2>
                    <Badge
                      tone={selectedFolder.docType.audience === 'student' ? 'brand' : 'dssh'}
                      dot={false}
                    >
                      {selectedFolder.docType.audience === 'student'
                        ? 'Student Filing'
                        : 'Faculty Filing'}
                    </Badge>
                    <Badge tone="success" dot={false}>
                      Permanent Retention
                    </Badge>
                  </div>
                  <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-600">
                    {selectedFolder.docType.summary}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-medium text-ink-700">
                    <span className="inline-flex items-center gap-1.5">
                      <Files className="size-3.5 text-brand-600" aria-hidden />
                      <strong className="text-ink-950">
                        {filteredDocs.length > 0 ? plural(filteredDocs.length, 'archived record') : 'No archived records'}
                      </strong>
                    </span>
                    {selectedFolder.totalSizeKb > 0 && (
                      <span className="inline-flex items-center gap-1.5">
                        <HardDrive className="size-3.5 text-brand-600" aria-hidden />
                        Storage used:{' '}
                        <strong className="font-mono text-ink-950">
                          {formatSize(selectedFolder.totalSizeKb)}
                        </strong>
                      </span>
                    )}
                    {selectedFolder.latestArchivedAt && (
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="size-3.5 text-brand-600" aria-hidden />
                        Last archived:{' '}
                        <strong className="text-ink-950">
                          {formatDate(selectedFolder.latestArchivedAt)}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Files inside the selected folder */}
            <ArchiveFilesSection
              db={db}
              docs={filteredDocs}
              viewMode={viewMode}
              showFolderBadge={false}
              onPreview={(doc) => setPreviewDoc(doc)}
              onDownload={handleDownloadDoc}
              onClearFilters={
                hasSearchOrFilter ? clearAllFilters : () => setSelectedTypeId(null)
              }
              clearFiltersLabel={hasSearchOrFilter ? 'Reset filters' : 'Back to Folders'}
              emptyTitle={
                hasSearchOrFilter
                  ? 'No Matching Archived Documents'
                  : EMPTY_YEAR_TITLE
              }
              emptyMessage={
                hasSearchOrFilter
                  ? 'No archived documents in this folder match your active search or filter criteria.'
                  : EMPTY_YEAR_MESSAGE
              }
            />
          </div>
        )}

        {/* ================================================================ */}
        {/* 2. ROOT ARCHIVE VIEW: ACADEMIC YEAR CABINETS & INSTITUTIONAL     */}
        {/*    REPOSITORY                                                    */}
        {/* ================================================================ */}
        {showRootFoldersView && !selectedAcademicYear && (
          <div className="space-y-8 p-5 sm:p-6">
            {/* Section A: Academic Year Archive Cabinets */}
            <section aria-labelledby="ay-vaults-heading">
              <div className="mb-5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-800 ring-1 ring-inset ring-brand-200">
                  <Calendar className="size-3.5" aria-hidden />
                  Academic Year Archive Cabinets
                </span>
                <h2
                  id="ay-vaults-heading"
                  className="mt-2.5 text-xl font-extrabold tracking-tight text-ink-950"
                >
                  Select an Academic Year
                </h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-600">
                  Institutional documents are organized by academic year. Open any cabinet below to inspect its category folders and permanently archived records.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {availableAcademicYears.map((ay, idx) => {
                  const isMostRecent = idx === 0
                  const docsInYear = archivedDocs.filter((d) => docAcademicYear(d) === ay)
                  const sizeInYear = docsInYear.reduce((acc, d) => acc + docTotalSizeKb(d), 0)
                  const categoriesInYear = new Set(docsInYear.map((d) => d.typeId)).size
                  const hasRecords = docsInYear.length > 0

                  return (
                    <button
                      key={ay}
                      type="button"
                      onClick={() => setSelectedAcademicYear(ay)}
                      className={cn(
                        'group flex h-full flex-col justify-between rounded-2xl border p-5 sm:p-6 text-left shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:shadow-raised',
                        isMostRecent
                          ? 'border-brand-300 bg-gradient-to-b from-brand-50/50 via-white to-white ring-1 ring-brand-200/70 hover:border-brand-500'
                          : 'border-ink-200/90 bg-white hover:border-brand-400',
                      )}
                    >
                      <div className="w-full">
                        <div className="flex items-start justify-between gap-3">
                          <span
                            className={cn(
                              'grid size-12 shrink-0 place-items-center rounded-2xl ring-1 ring-inset transition-colors',
                              isMostRecent
                                ? 'bg-brand-600 text-white ring-brand-700/20 shadow-xs'
                                : 'bg-brand-50 text-brand-700 ring-brand-200/70 group-hover:bg-brand-600 group-hover:text-white',
                            )}
                          >
                            <Archive className="size-6" aria-hidden />
                          </span>

                          {isMostRecent ? (
                            <span className="inline-flex items-center rounded-full bg-brand-100/90 px-2.5 py-1 text-xs font-bold text-brand-800 ring-1 ring-inset ring-brand-200">
                              Current Year
                            </span>
                          ) : hasRecords ? (
                            <span className="inline-flex items-center rounded-full bg-ink-100 px-2.5 py-1 text-xs font-semibold text-ink-700">
                              {plural(categoriesInYear, 'category')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-ink-100/80 px-2.5 py-1 text-xs font-medium text-ink-500">
                              No Records Yet
                            </span>
                          )}
                        </div>

                        <div className="mt-4">
                          <span className="text-xs font-bold uppercase tracking-wider text-brand-700">
                            Academic Year
                          </span>
                          <h3 className="mt-0.5 text-lg font-extrabold tracking-tight text-ink-950 transition-colors group-hover:text-brand-700">
                            Academic Year {ay}
                          </h3>
                          <p className="mt-1 text-xs leading-relaxed text-ink-600">
                            {hasRecords
                              ? `Contains archived records across ${plural(categoriesInYear, 'document category')}.`
                              : 'Ready to retain finalized records transferred for this academic year.'}
                          </p>
                        </div>

                        {/* Clear, Prominent Real-DB Metrics */}
                        <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl bg-ink-50/80 p-3.5 ring-1 ring-inset ring-ink-100 min-[360px]:grid-cols-2">
                          <div>
                            <p className="text-xs font-medium text-ink-600">
                              Archived Records
                            </p>
                            <p
                              className={cn(
                                'mt-1 tabular-nums',
                                hasRecords
                                  ? 'text-base font-extrabold text-ink-950'
                                  : 'text-sm font-semibold text-ink-500',
                              )}
                            >
                              {hasRecords ? plural(docsInYear.length, 'record') : 'None yet'}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs font-medium text-ink-600">
                              Storage Used
                            </p>
                            <p
                              className={cn(
                                'mt-1 font-mono tabular-nums',
                                sizeInYear > 0
                                  ? 'text-base font-extrabold text-ink-950'
                                  : 'text-sm font-semibold text-ink-400',
                              )}
                            >
                              {sizeInYear > 0 ? formatSize(sizeInYear) : '—'}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="mt-5 flex w-full items-center justify-between border-t border-ink-100 pt-3.5 text-xs">
                        <span className="font-medium text-ink-600">
                          {hasRecords ? 'Permanent retention' : 'Empty cabinet'}
                        </span>
                        <span className="inline-flex items-center gap-1 font-bold text-brand-700 transition-transform group-hover:translate-x-0.5">
                          <span>Open Year Vault</span>
                          <ChevronRight className="size-4" aria-hidden />
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Section B: Distinct Institutional Repository Section */}
            <section
              aria-labelledby="institutional-repo-heading"
              className="border-t border-ink-100 pt-7"
            >
              <div className="mb-4">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 px-3 py-1 text-xs font-bold text-ink-700 ring-1 ring-inset ring-ink-200/80">
                  <Building2 className="size-3.5 text-brand-700" aria-hidden />
                  Institutional Repository
                </span>
                <h2
                  id="institutional-repo-heading"
                  className="mt-2 text-lg font-extrabold tracking-tight text-ink-950"
                >
                  Complete Archive Across All Academic Years
                </h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-600">
                  View and audit every permanently archived document across all academic years in a single unified institutional repository.
                </p>
              </div>

              <button
                type="button"
                onClick={openInstitutionalRepository}
                className="group flex w-full flex-col gap-5 rounded-2xl border border-brand-200/90 bg-gradient-to-r from-brand-50/45 via-white to-white p-5 sm:p-6 text-left shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-raised lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="flex items-start gap-4">
                  <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-600 text-white shadow-xs">
                    <Files className="size-6" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-base font-extrabold text-ink-950 transition-colors group-hover:text-brand-700">
                      Institutional Repository
                    </h3>
                    <p className="mt-1 max-w-xl text-xs leading-relaxed text-ink-600 sm:text-sm">
                      Deduplicated totals calculated directly from live institutional records across {plural(availableAcademicYears.length, 'academic year')}.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-4 sm:flex-row sm:items-center lg:shrink-0">
                  <div className="grid grid-cols-1 gap-3 rounded-xl bg-white/90 px-4 py-3 ring-1 ring-inset ring-ink-200/80 min-[360px]:grid-cols-2 sm:gap-4">
                    <div>
                      <p className="text-xs font-medium text-ink-600">
                        Total Archived Records
                      </p>
                      <p
                        className={cn(
                          'mt-0.5 tabular-nums',
                          allArchivedDocs.length > 0
                            ? 'text-base font-extrabold text-ink-950'
                            : 'text-sm font-semibold text-ink-500',
                        )}
                      >
                        {allArchivedDocs.length > 0
                          ? plural(allArchivedDocs.length, 'record')
                          : 'No records yet'}
                      </p>
                    </div>
                    <div className="border-l border-ink-100 pl-4">
                      <p className="text-xs font-medium text-ink-600">
                        Total Storage Used
                      </p>
                      <p
                        className={cn(
                          'mt-0.5 font-mono tabular-nums',
                          totalVaultSizeKb > 0
                            ? 'text-base font-extrabold text-ink-950'
                            : 'text-sm font-semibold text-ink-400',
                        )}
                      >
                        {totalVaultSizeKb > 0 ? formatSize(totalVaultSizeKb) : '—'}
                      </p>
                    </div>
                  </div>

                  <span className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition-colors group-hover:bg-brand-700 sm:text-sm">
                    <span>Browse All Archived Documents</span>
                    <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </div>
              </button>
            </section>
          </div>
        )}

        {/* ================================================================ */}
        {/* 2B. SELECTED ACADEMIC YEAR VIEW (EMPTY STATE OR FOLDERS + FILES) */}
        {/* ================================================================ */}
        {showRootFoldersView && selectedAcademicYear && (
          <div className="space-y-8 p-5 sm:p-6">
            {/* Active Academic Year Banner */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-brand-50/60 p-4 sm:p-5 ring-1 ring-inset ring-brand-200">
              <div className="flex items-center gap-3.5">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-600 text-white shadow-2xs">
                  <Calendar className="size-5" aria-hidden />
                </span>
                <div>
                  <h2 className="text-base font-extrabold text-brand-950">
                    {selectedAcademicYear === 'all'
                      ? 'Institutional Repository — All Academic Years'
                      : `Academic Year ${selectedAcademicYear} Archive Vault`}
                  </h2>
                  <p className="mt-0.5 text-xs text-brand-800/90 sm:text-sm">
                    {docsInSelectedYear.length > 0
                      ? `Showing ${plural(docsInSelectedYear.length, 'permanently archived record')} across ${plural(populatedFolderCount, 'active category')} for ${selectedAcademicYear === 'all' ? 'all academic years' : `AY ${selectedAcademicYear}`}.`
                      : `Permanent archive cabinet for ${selectedAcademicYear === 'all' ? 'all academic years' : `AY ${selectedAcademicYear}`}.`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAcademicYear(null)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200 shadow-2xs transition-colors hover:bg-brand-50"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                <span>Switch Academic Year</span>
              </button>
            </div>

            {docsInSelectedYear.length === 0 ? (
              /* Clean, Single, Informative Empty State — Zero Redundant Empty Messages */
              <div className="rounded-2xl border border-ink-100 bg-ink-50/40 px-6 py-10">
                <EmptyState
                  icon={Archive}
                  title={EMPTY_YEAR_TITLE}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={ArrowLeft}
                      onClick={() => setSelectedAcademicYear(null)}
                    >
                      Back to Academic Years
                    </Button>
                  }
                >
                  {selectedAcademicYear === 'all' ? EMPTY_VAULT_MESSAGE : EMPTY_YEAR_MESSAGE}
                </EmptyState>
              </div>
            ) : (
              <>
                {/* Top-Level Category Folders Section */}
                <section aria-labelledby="archive-folders-heading">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3
                        id="archive-folders-heading"
                        className="text-sm font-extrabold uppercase tracking-wider text-ink-800"
                      >
                        Category Folders ({visibleFolders.length})
                      </h3>
                      <p className="mt-0.5 text-xs text-ink-600">
                        Select any institutional folder to inspect archived records by document type.
                      </p>
                    </div>

                    {/* Filter Pill: All Categories vs Populated Only */}
                    <div className="inline-flex items-center rounded-lg bg-ink-50 p-0.5 ring-1 ring-inset ring-ink-200">
                      <button
                        type="button"
                        onClick={() => setFolderFilter('all')}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                          folderFilter === 'all'
                            ? 'bg-white text-brand-800 shadow-xs ring-1 ring-ink-200'
                            : 'text-ink-600 hover:text-ink-900',
                        )}
                      >
                        All Categories ({categoryFolders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFolderFilter('populated')}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                          folderFilter === 'populated'
                            ? 'bg-white text-brand-800 shadow-xs ring-1 ring-ink-200'
                            : 'text-ink-600 hover:text-ink-900',
                        )}
                      >
                        With Records ({populatedFolderCount})
                      </button>
                    </div>
                  </div>

                  {viewMode === 'grid' ? (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {visibleFolders.map((folder) => {
                        const hasRecords = folder.count > 0
                        return (
                          <button
                            key={folder.docType.id}
                            type="button"
                            onClick={() => setSelectedTypeId(folder.docType.id)}
                            className={cn(
                              'group flex h-full flex-col justify-between rounded-xl p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-raised',
                              hasRecords
                                ? 'bg-white ring-1 ring-ink-200 hover:ring-brand-400'
                                : 'bg-ink-50/50 ring-1 ring-ink-100 hover:bg-white hover:ring-ink-300',
                            )}
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2">
                                <span
                                  className={cn(
                                    'grid size-10 shrink-0 place-items-center rounded-xl transition-transform group-hover:scale-105',
                                    hasRecords
                                      ? 'bg-amber-100 text-warning-700 ring-1 ring-inset ring-amber-300'
                                      : 'bg-ink-100 text-ink-500',
                                  )}
                                >
                                  {hasRecords ? (
                                    <FolderOpen className="size-5" aria-hidden />
                                  ) : (
                                    <Folder className="size-5" aria-hidden />
                                  )}
                                </span>

                                <span
                                  className={cn(
                                    'inline-flex items-center rounded-lg px-2 py-0.5 text-xs font-bold tabular-nums',
                                    hasRecords
                                      ? 'bg-brand-600 text-white'
                                      : 'bg-ink-100 text-ink-500',
                                  )}
                                >
                                  {hasRecords ? plural(folder.count, 'file') : 'Empty'}
                                </span>
                              </div>

                              <h4 className="mt-3 line-clamp-1 text-sm font-bold text-ink-900 group-hover:text-brand-700">
                                {folder.docType.name}
                              </h4>
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-600">
                                {folder.docType.summary}
                              </p>
                            </div>

                            <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-2.5 text-xs text-ink-600">
                              <span className="font-medium">
                                {folder.latestArchivedAt
                                  ? `Archived ${formatDate(folder.latestArchivedAt)}`
                                  : 'No records yet'}
                              </span>
                              {folder.totalSizeKb > 0 && (
                                <span className="font-mono font-semibold text-ink-700">
                                  {formatSize(folder.totalSizeKb)}
                                </span>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl ring-1 ring-ink-100">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-ink-100 bg-ink-50/70 text-xs font-semibold uppercase tracking-wider text-ink-600">
                            <th className="min-w-[280px] px-4 py-3.5">Category Folder</th>
                            <th className="min-w-[130px] px-4 py-3.5">Filing Type</th>
                            <th className="min-w-[120px] px-4 py-3.5">Archived Records</th>
                            <th className="min-w-[110px] px-4 py-3.5">Vault Storage</th>
                            <th className="min-w-[160px] px-4 py-3.5">Last Archived</th>
                            <th className="min-w-[130px] px-4 py-3.5 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-ink-100 bg-white">
                          {visibleFolders.map((folder) => {
                            const hasRecords = folder.count > 0
                            return (
                              <tr
                                key={folder.docType.id}
                                onClick={() => setSelectedTypeId(folder.docType.id)}
                                className="group cursor-pointer transition-colors hover:bg-brand-50/60"
                              >
                                <td className="px-4 py-3.5">
                                  <div className="flex items-center gap-3">
                                    <span
                                      className={cn(
                                        'grid size-9 shrink-0 place-items-center rounded-lg ring-1 ring-inset',
                                        hasRecords
                                          ? 'bg-amber-100 text-warning-700 ring-amber-300'
                                          : 'bg-ink-100 text-ink-500 ring-ink-200',
                                      )}
                                    >
                                      {hasRecords ? (
                                        <FolderOpen className="size-4" aria-hidden />
                                      ) : (
                                        <Folder className="size-4" aria-hidden />
                                      )}
                                    </span>
                                    <div className="min-w-0">
                                      <div className="font-bold text-ink-900 group-hover:text-brand-700">
                                        {folder.docType.name}
                                      </div>
                                      <div className="line-clamp-1 text-xs text-ink-600">
                                        {folder.docType.summary}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-4 py-3.5">
                                  <Badge
                                    tone={folder.docType.audience === 'student' ? 'brand' : 'dssh'}
                                    dot={false}
                                  >
                                    {folder.docType.audience === 'student' ? 'Student' : 'Faculty'}
                                  </Badge>
                                </td>
                                <td className="px-4 py-3.5">
                                  <span
                                    className={cn(
                                      'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold tabular-nums',
                                      hasRecords
                                        ? 'bg-brand-50 text-brand-800 ring-1 ring-inset ring-brand-200'
                                        : 'text-ink-500',
                                    )}
                                  >
                                    {hasRecords ? plural(folder.count, 'file') : 'Empty'}
                                  </span>
                                </td>
                                <td className="px-4 py-3.5 font-mono text-xs text-ink-700">
                                  {folder.totalSizeKb > 0 ? formatSize(folder.totalSizeKb) : '—'}
                                </td>
                                <td className="px-4 py-3.5 text-xs text-ink-600">
                                  {folder.latestArchivedAt ? formatDate(folder.latestArchivedAt) : '—'}
                                </td>
                                <td className="px-4 py-3.5 text-right">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setSelectedTypeId(folder.docType.id)
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-ink-50 px-3 py-1.5 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-ink-200 transition-colors hover:bg-brand-600 hover:text-white"
                                  >
                                    <span>Open Folder</span>
                                    <ChevronRight className="size-3.5" aria-hidden />
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Sub-section: Archived Records in Selected Academic Year */}
                <section
                  aria-labelledby="recent-releases-heading"
                  className="border-t border-ink-100 pt-6"
                >
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3
                        id="recent-releases-heading"
                        className="text-sm font-extrabold uppercase tracking-wider text-ink-800"
                      >
                        Archived Records ({filteredDocs.length})
                      </h3>
                      <p className="mt-0.5 text-xs text-ink-600">
                        Click any document card or row to launch the In-App Document Previewer.
                      </p>
                    </div>
                  </div>

                  <ArchiveFilesSection
                    db={db}
                    docs={filteredDocs}
                    viewMode={viewMode}
                    showFolderBadge
                    onPreview={(doc) => setPreviewDoc(doc)}
                    onDownload={handleDownloadDoc}
                    onFolderClick={(typeId) => setSelectedTypeId(typeId)}
                    emptyTitle={EMPTY_YEAR_TITLE}
                    emptyMessage={
                      selectedAcademicYear === 'all' ? EMPTY_VAULT_MESSAGE : EMPTY_YEAR_MESSAGE
                    }
                  />
                </section>
              </>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* 3. FLAT ALL-FILES VIEW (INSTITUTIONAL REPOSITORY) OR FILTERED    */}
        {/* ================================================================ */}
        {!selectedFolder && !showRootFoldersView && (
          <div className="space-y-5 p-5 sm:p-6">
            {groupMode === 'all' && !hasSearchOrFilter && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-brand-50/60 p-4 sm:p-5 ring-1 ring-inset ring-brand-200">
                <div className="flex items-center gap-3.5">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-600 text-white shadow-2xs">
                    <Building2 className="size-5" aria-hidden />
                  </span>
                  <div>
                    <h2 className="text-base font-extrabold text-brand-950">
                      {selectedAcademicYear && selectedAcademicYear !== 'all'
                        ? `Academic Year ${selectedAcademicYear} — All Archived Documents`
                        : 'Institutional Repository — All Academic Years'}
                    </h2>
                    <p className="mt-0.5 text-xs text-brand-800/90 sm:text-sm">
                      {filteredDocs.length > 0
                        ? `${plural(filteredDocs.length, 'permanently archived record')} · ${totalVaultSizeKb > 0 ? formatSize(totalVaultSizeKb) : 'No file storage used'}`
                        : 'Complete institutional archive across all academic years.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setGroupMode('folders')
                    setSelectedAcademicYear(null)
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200 shadow-2xs transition-colors hover:bg-brand-50"
                >
                  <ArrowLeft className="size-3.5" aria-hidden />
                  <span>Back to Academic Years</span>
                </button>
              </div>
            )}

            {hasSearchOrFilter && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-brand-50/70 px-4 py-3 ring-1 ring-inset ring-brand-200">
                <div className="flex items-center gap-2 text-xs font-medium text-brand-900 sm:text-sm">
                  <Search className="size-4 shrink-0 text-brand-700" aria-hidden />
                  <span>
                    Showing <strong>{filteredDocs.length}</strong> matching archived{' '}
                    {filteredDocs.length === 1 ? 'record' : 'records'}
                    {selectedAcademicYear && selectedAcademicYear !== 'all'
                      ? ` in AY ${selectedAcademicYear}`
                      : ' across all academic years'}
                    .
                  </span>
                </div>
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs font-bold text-brand-700 hover:underline"
                >
                  Clear filters
                </button>
              </div>
            )}

            <ArchiveFilesSection
              db={db}
              docs={filteredDocs}
              viewMode={viewMode}
              showFolderBadge
              onPreview={(doc) => setPreviewDoc(doc)}
              onDownload={handleDownloadDoc}
              onFolderClick={(typeId) => setSelectedTypeId(typeId)}
              onClearFilters={hasSearchOrFilter ? clearAllFilters : undefined}
              emptyTitle={
                hasSearchOrFilter
                  ? 'No Matching Archived Documents'
                  : EMPTY_YEAR_TITLE
              }
              emptyMessage={
                hasSearchOrFilter
                  ? 'Try adjusting your Search Vault keywords or Advanced Filter selections to view matching records.'
                  : selectedAcademicYear && selectedAcademicYear !== 'all'
                    ? EMPTY_YEAR_MESSAGE
                    : EMPTY_VAULT_MESSAGE
              }
            />
          </div>
        )}
      </div>

      {/* Direct 1-Click In-App Document Preview Modal */}
      {previewDoc && (
        <DocumentPreviewModal
          open={!!previewDoc}
          onClose={() => setPreviewDoc(null)}
          doc={previewDoc}
          db={db}
          initialAttachmentId={
            previewDoc.attachments.find((a) => a.isSignedCopy)?.id ??
            previewDoc.attachments[0]?.id
          }
        />
      )}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Sub-component: Grid vs. List Archive File Renderer                         */
/* -------------------------------------------------------------------------- */

function ArchiveFilesSection({
  db,
  docs,
  viewMode,
  showFolderBadge,
  onPreview,
  onDownload,
  onFolderClick,
  onClearFilters,
  clearFiltersLabel = 'Reset filters',
  emptyTitle,
  emptyMessage,
}: {
  db: Database
  docs: DocRecord[]
  viewMode: ArchiveLayoutMode
  showFolderBadge?: boolean
  onPreview: (doc: DocRecord) => void
  onDownload: (doc: DocRecord) => void
  onFolderClick?: (typeId: string) => void
  onClearFilters?: () => void
  clearFiltersLabel?: string
  emptyTitle: string
  emptyMessage: string
}) {
  if (docs.length === 0) {
    return (
      <div className="rounded-2xl border border-ink-100 bg-ink-50/40 px-6 py-10">
        <EmptyState
          icon={onClearFilters ? SearchX : Archive}
          title={emptyTitle}
          action={
            onClearFilters ? (
              <Button variant="secondary" size="sm" onClick={onClearFilters}>
                {clearFiltersLabel}
              </Button>
            ) : undefined
          }
        >
          {emptyMessage}
        </EmptyState>
      </div>
    )
  }

  if (viewMode === 'grid') {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {docs.map((doc) => (
          <ArchiveGridCard
            key={doc.id}
            db={db}
            doc={doc}
            showFolderBadge={showFolderBadge}
            onPreview={() => onPreview(doc)}
            onDownload={() => onDownload(doc)}
            onFolderClick={onFolderClick}
          />
        ))}
      </div>
    )
  }

  return (
    <ArchiveListTable
      db={db}
      docs={docs}
      showFolderBadge={showFolderBadge}
      onPreview={onPreview}
      onDownload={onDownload}
      onFolderClick={onFolderClick}
    />
  )
}

/* -------------------------------------------------------------------------- */
/* Grid View Card                                                             */
/* -------------------------------------------------------------------------- */

function ArchiveGridCard({
  db,
  doc,
  showFolderBadge,
  onPreview,
  onDownload,
  onFolderClick,
}: {
  db: Database
  doc: DocRecord
  showFolderBadge?: boolean
  onPreview: () => void
  onDownload: () => void
  onFolderClick?: (typeId: string) => void
}) {
  const docType: DocumentType | undefined = typeOf(db, doc)
  const requesterName = docRequesterName(db, doc)
  const requesterRole = docRequesterRoleLabel(db, doc)
  const requestingOffice = docRequestingOffice(db, doc)
  const signedCopy = doc.attachments.find((a) => a.isSignedCopy)
  const primaryFile = signedCopy ?? doc.attachments[0]
  const totalKb = docTotalSizeKb(doc)
  const archivedAt = docArchivedAt(doc)
  const archivedBy = docArchivedBy(doc)

  return (
    <div
      onClick={onPreview}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onPreview()
        }
      }}
      className="group flex h-full cursor-pointer flex-col justify-between rounded-xl bg-white p-5 shadow-card ring-1 ring-ink-200/80 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-raised hover:ring-brand-400"
    >
      <div>
        {/* Card Header: File Type Icon + Category Badge + Unit Badge */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                'grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-inset transition-colors',
                signedCopy
                  ? 'bg-success-50 text-success-600 ring-success-100 group-hover:bg-success-100/70'
                  : 'bg-brand-50 text-brand-700 ring-brand-100 group-hover:bg-brand-100/70',
              )}
            >
              {signedCopy ? (
                <FileCheck2 className="size-5" aria-hidden />
              ) : (
                <FileText className="size-5" aria-hidden />
              )}
            </span>

            <div className="min-w-0">
              {showFolderBadge && docType ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onFolderClick?.(doc.typeId)
                  }}
                  className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md bg-amber-100/70 px-2 py-0.5 text-xs font-bold text-warning-700 ring-1 ring-inset ring-amber-300 transition-colors hover:bg-amber-200/70"
                  title={`Open folder: ${docType.name}`}
                >
                  <Folder className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{docType.name}</span>
                </button>
              ) : (
                <span className="block truncate text-xs font-bold text-brand-800">
                  {docType?.name ?? doc.typeId}
                </span>
              )}
              <span className="mt-0.5 block font-mono text-xs font-semibold text-ink-600">
                {controlNumber(doc)}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700 ring-1 ring-inset ring-brand-200/60">
              AY {docAcademicYear(doc)}
            </span>
            <Badge tone={doc.origin === 'IDS' ? 'ids' : 'brand'} dot={false}>
              {doc.origin}
            </Badge>
          </div>
        </div>

        {/* Document Title & Mini File Preview Strip */}
        <div className="mt-4">
          <Link
            to={`/app/documents/${doc.id}`}
            onClick={(e) => e.stopPropagation()}
            title={doc.title}
            className="line-clamp-2 text-sm font-bold leading-snug text-ink-950 hover:underline group-hover:text-brand-700"
          >
            {doc.title}
          </Link>
          <p className="mt-1 truncate text-xs text-ink-600" title={requestingOffice}>
            {requestingOffice}
          </p>

          {/* Attached Signed Scan Pill */}
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-ink-50/80 px-3 py-2 text-xs ring-1 ring-inset ring-ink-100">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2
                className="size-3.5 shrink-0 text-success-600"
                aria-hidden
              />
              <span className="truncate font-medium text-ink-700">
                {primaryFile ? primaryFile.name : 'Official Record Sheet'}
              </span>
            </div>
            <span className="shrink-0 font-mono text-xs text-ink-600">
              {totalKb > 0 ? formatSize(totalKb) : '—'}
            </span>
          </div>
        </div>
      </div>

      {/* Card Footer: Requester + Archived Metadata + Action Bar */}
      <div className="mt-4 space-y-3 border-t border-ink-100 pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <Avatar name={requesterName} size="sm" />
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-ink-900">
                {requesterName}
              </p>
              <p className="truncate text-xs text-ink-600">
                {requesterRole}
              </p>
            </div>
          </div>

          <div className="shrink-0 text-right">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-800">
              <Calendar className="size-3 text-ink-400" aria-hidden />
              {formatDate(archivedAt)}
            </span>
            <p className="inline-flex items-center justify-end gap-1 text-[11px] text-ink-600">
              <UserCheck className="size-3 text-ink-400" aria-hidden />
              <span className="max-w-[130px] truncate">{archivedBy}</span>
            </p>
          </div>
        </div>

        {/* Action Bar */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onPreview()
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-brand-700"
              title="Preview signed document in-app"
            >
              <Eye className="size-3.5" aria-hidden />
              <span>Preview</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onDownload()
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-ink-50 px-2.5 py-1.5 text-xs font-semibold text-ink-700 ring-1 ring-inset ring-ink-200 transition-colors hover:bg-ink-100 hover:text-ink-900"
              title="Download official PDF copy"
            >
              <Download className="size-3.5" aria-hidden />
              <span>PDF</span>
            </button>
          </div>

          <Link
            to={`/app/documents/${doc.id}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-50"
          >
            <span>Audit Trail</span>
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* List View Table                                                            */
/* -------------------------------------------------------------------------- */

function ArchiveListTable({
  db,
  docs,
  showFolderBadge,
  onPreview,
  onDownload,
  onFolderClick,
}: {
  db: Database
  docs: DocRecord[]
  showFolderBadge?: boolean
  onPreview: (doc: DocRecord) => void
  onDownload: (doc: DocRecord) => void
  onFolderClick?: (typeId: string) => void
}) {
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-ink-100">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-ink-100 bg-ink-50/70 text-xs font-semibold uppercase tracking-wider text-ink-600">
            <th className="min-w-[260px] px-4 py-3.5">Document &amp; Control No.</th>
            {showFolderBadge && (
              <th className="min-w-[180px] px-4 py-3.5">Document Type</th>
            )}
            <th className="min-w-[110px] whitespace-nowrap px-4 py-3.5">Academic Year</th>
            <th className="min-w-[170px] px-4 py-3.5">Requesting Office</th>
            <th className="min-w-[170px] px-4 py-3.5">Requester</th>
            <th className="min-w-[160px] whitespace-nowrap px-4 py-3.5">
              Date Archived &amp; By
            </th>
            <th className="min-w-[90px] whitespace-nowrap px-4 py-3.5">Size</th>
            <th className="min-w-[190px] px-4 py-3.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-100 bg-white">
          {docs.map((doc) => {
            const docType = typeOf(db, doc)
            const requesterName = docRequesterName(db, doc)
            const requesterRole = docRequesterRoleLabel(db, doc)
            const requestingOffice = docRequestingOffice(db, doc)
            const signedCopy = doc.attachments.find((a) => a.isSignedCopy)
            const totalKb = docTotalSizeKb(doc)
            const archivedAt = docArchivedAt(doc)
            const archivedBy = docArchivedBy(doc)

            return (
              <tr
                key={doc.id}
                onClick={() => onPreview(doc)}
                className="group cursor-pointer transition-colors hover:bg-brand-50/60"
              >
                {/* Name & Control Number */}
                <td className="max-w-md px-4 py-3.5">
                  <div className="flex items-start gap-3">
                    <span
                      className={cn(
                        'mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg ring-1 ring-inset',
                        signedCopy
                          ? 'bg-success-50 text-success-600 ring-success-100'
                          : 'bg-brand-50 text-brand-700 ring-brand-100',
                      )}
                    >
                      {signedCopy ? (
                        <FileCheck2 className="size-4" aria-hidden />
                      ) : (
                        <FileText className="size-4" aria-hidden />
                      )}
                    </span>
                    <div className="min-w-0">
                      <Link
                        to={`/app/documents/${doc.id}`}
                        onClick={(e) => e.stopPropagation()}
                        title={doc.title}
                        className="block truncate font-semibold text-ink-950 hover:underline group-hover:text-brand-700"
                      >
                        {doc.title}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-600">
                        <span className="font-mono font-medium">
                          {controlNumber(doc)}
                        </span>
                        {signedCopy && (
                          <span className="rounded bg-success-50 px-1.5 py-0.5 text-[11px] font-bold text-success-700 ring-1 ring-inset ring-success-100">
                            Signed Copy
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </td>

                {/* Document Type */}
                {showFolderBadge && (
                  <td className="px-4 py-3.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onFolderClick?.(doc.typeId)
                      }}
                      className="inline-flex max-w-[200px] items-center gap-1.5 truncate rounded-lg bg-amber-100/60 px-2.5 py-1 text-xs font-semibold text-warning-700 ring-1 ring-inset ring-amber-300 transition-colors hover:bg-amber-200/70"
                    >
                      <Folder className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{docType?.name ?? doc.typeId}</span>
                    </button>
                  </td>
                )}

                {/* Academic Year */}
                <td className="whitespace-nowrap px-4 py-3.5">
                  <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200/60">
                    AY {docAcademicYear(doc)}
                  </span>
                </td>

                {/* Requesting Office & Unit */}
                <td className="px-4 py-3.5">
                  <div className="max-w-[200px] truncate text-xs font-semibold text-ink-800" title={requestingOffice}>
                    {requestingOffice}
                  </div>
                  <div className="mt-1">
                    <Badge tone={doc.origin === 'IDS' ? 'ids' : 'brand'} dot={false}>
                      {doc.origin}
                    </Badge>
                  </div>
                </td>

                {/* Requester */}
                <td className="px-4 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <Avatar name={requesterName} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-ink-900">
                        {requesterName}
                      </p>
                      <p className="truncate text-xs text-ink-600">
                        {requesterRole}
                      </p>
                    </div>
                  </div>
                </td>

                {/* Date Archived & Archived By */}
                <td className="whitespace-nowrap px-4 py-3.5">
                  <div className="text-xs font-semibold text-ink-900">
                    {formatDate(archivedAt)}
                  </div>
                  <div className="text-xs text-ink-600" title={`Archived ${timeAgo(archivedAt)}`}>
                    By {archivedBy}
                  </div>
                </td>

                {/* File Size */}
                <td className="whitespace-nowrap px-4 py-3.5 font-mono text-xs text-ink-700">
                  {totalKb > 0 ? formatSize(totalKb) : '—'}
                </td>

                {/* Actions */}
                <td className="whitespace-nowrap px-4 py-3.5 text-right">
                  <div className="inline-flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onPreview(doc)
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-brand-50 px-2.5 py-1.5 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 transition-colors hover:bg-brand-600 hover:text-white"
                      title="In-App Quick Preview"
                    >
                      <Eye className="size-3.5" aria-hidden />
                      <span>Preview</span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onDownload(doc)
                      }}
                      className="inline-flex items-center rounded-lg bg-ink-50 p-1.5 text-ink-600 ring-1 ring-inset ring-ink-200 transition-colors hover:bg-ink-100 hover:text-ink-900"
                      title="Download PDF Copy"
                      aria-label={`Download ${doc.title}`}
                    >
                      <Download className="size-3.5" aria-hidden />
                    </button>

                    <Link
                      to={`/app/documents/${doc.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-0.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-50"
                      title="View Full Audit Record"
                    >
                      <span>Record</span>
                      <ArrowUpRight className="size-3.5" aria-hidden />
                    </Link>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
