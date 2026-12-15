import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Megaphone,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input, Select, Textarea } from '../../components/form'
import {
  FilterSearchInput,
  SearchFilterBar,
} from '../../components/SearchFilterBar'
import { useToast } from '../../components/Toast'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Segmented,
  cn,
} from '../../components/ui'
import { downloadGeneratedPdf } from '../../content/language'
import { api, useDb } from '../../data/store'
import type { Notice, NoticeAttachment, NoticeAudience, NoticeStatus, User } from '../../data/types'
import { downloadStoredFile } from '../../lib/storedFiles'
import { formatDate, formatDateTime, timeAgo } from '../../lib/time'

const AUDIENCE_LABELS: Record<NoticeAudience, string> = {
  all: 'All College Community',
  faculty: 'All Faculty',
  selected_faculty: 'Specific Faculty Members',
  students: 'Students Only',
  reviewers: 'Reviewing Offices & Evaluators',
  staff: 'Administrative Staff',
}

const AUDIENCE_TONES: Record<NoticeAudience, 'brand' | 'success' | 'warning' | 'neutral' | 'danger'> = {
  all: 'brand',
  faculty: 'success',
  selected_faculty: 'brand',
  students: 'warning',
  reviewers: 'danger',
  staff: 'neutral',
}

const CATEGORY_SUGGESTIONS = [
  'Official College Notice',
  'Approved Minutes of Meeting',
  'Faculty Advisory',
  'Academic Memorandum',
  'Meeting Agenda',
  'Examination & Grading Notice',
] as const

const MAX_NOTICE_ATTACHMENTS = 10

function deriveKindFromCategory(category: string): 'notice' | 'minutes' {
  return /minute/i.test(category) ? 'minutes' : 'notice'
}

function getNoticeCategoryLabel(notice: Notice): string {
  if (notice.category && notice.category.trim()) return notice.category.trim()
  return notice.kind === 'minutes' ? 'Approved Minutes of Meeting' : 'Official College Notice'
}

function resolveNoticeTargetFacultyNames(notice: Notice, facultyNameById: Map<string, string>): string[] {
  if (Array.isArray(notice.targetUserNames) && notice.targetUserNames.length > 0) {
    return notice.targetUserNames.filter(Boolean)
  }
  if (Array.isArray(notice.targetUserIds) && notice.targetUserIds.length > 0) {
    return notice.targetUserIds.map((id) => facultyNameById.get(String(id)) || String(id)).filter(Boolean)
  }
  return []
}

function formatTargetAudienceSummary(notice: Notice, facultyNameById: Map<string, string>): string {
  const aud = notice.targetAudience || 'all'
  if (aud !== 'selected_faculty') return AUDIENCE_LABELS[aud]
  const names = resolveNoticeTargetFacultyNames(notice, facultyNameById)
  if (names.length === 0) return AUDIENCE_LABELS.selected_faculty
  if (names.length <= 2) return `Selected Faculty: ${names.join(', ')}`
  return `Selected Faculty (${names.length}): ${names.slice(0, 2).join(', ')} +${names.length - 2} more`
}

function formatTargetAudienceFull(notice: Notice, facultyNameById: Map<string, string>): string {
  const aud = notice.targetAudience || 'all'
  if (aud !== 'selected_faculty') return AUDIENCE_LABELS[aud]
  const names = resolveNoticeTargetFacultyNames(notice, facultyNameById)
  return names.length > 0 ? `Selected Faculty (${names.join(', ')})` : AUDIENCE_LABELS.selected_faculty
}

function userMatchesNoticeAudience(notice: Notice, recipient: Pick<User, 'id' | 'role' | 'active'>): boolean {
  if (!recipient.active) return false
  const aud = notice.targetAudience || 'all'
  if (aud === 'all') return recipient.role !== 'student'
  if (aud === 'students' && recipient.role === 'student') return true
  if (aud === 'faculty' && recipient.role === 'faculty') return true
  if (aud === 'selected_faculty') {
    return recipient.role === 'faculty' && (notice.targetUserIds ?? []).map(String).includes(String(recipient.id))
  }
  if (
    aud === 'reviewers' &&
    ['chairperson', 'dean', 'ids_principal', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor'].includes(recipient.role)
  )
    return true
  if (aud === 'staff' && ['secretary', 'admin', 'faculty'].includes(recipient.role)) return true
  return false
}

function FacultyRecipientPicker({
  registeredFaculty,
  selectedIds,
  onChange,
  error,
  idPrefix,
}: {
  registeredFaculty: User[]
  selectedIds: string[]
  onChange: (nextIds: string[]) => void
  error?: string | null
  idPrefix: string
}) {
  const [query, setQuery] = useState('')
  const selectedSet = useMemo(() => new Set(selectedIds.map(String)), [selectedIds])

  const filteredFaculty = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return registeredFaculty
    return registeredFaculty.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.email.toLowerCase().includes(q) ||
        (f.department || '').toLowerCase().includes(q) ||
        (f.origin || '').toLowerCase().includes(q),
    )
  }, [registeredFaculty, query])

  const selectedUsers = useMemo(
    () => registeredFaculty.filter((f) => selectedSet.has(String(f.id))),
    [registeredFaculty, selectedSet],
  )

  const toggleId = (id: string) => {
    if (selectedSet.has(id)) {
      onChange(selectedIds.filter((item) => String(item) !== id))
    } else {
      onChange([...selectedIds, id])
    }
  }

  return (
    <div
      className={cn(
        'space-y-3 rounded-xl border bg-ink-50/50 p-3.5 transition-colors',
        error ? 'border-danger-400 bg-danger-50/20' : 'border-ink-200',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="size-4 text-brand-700" aria-hidden />
          <span className="text-sm font-semibold text-ink-900">Select Registered Faculty</span>
          <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-800">
            {selectedUsers.length} of {registeredFaculty.length} selected
          </span>
        </div>
        {registeredFaculty.length > 0 && (
          <div className="flex items-center gap-2 text-xs font-semibold">
            <button
              type="button"
              onClick={() => onChange(registeredFaculty.map((f) => f.id))}
              className="text-brand-700 hover:underline"
            >
              Select all
            </button>
            {selectedIds.length > 0 && (
              <>
                <span className="text-ink-300" aria-hidden>·</span>
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="text-ink-600 hover:text-danger-700 hover:underline"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-ink-600">
        Only the selected active faculty members registered in CESS DocuFlow will see this announcement and receive notifications.
      </p>

      {selectedUsers.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selectedUsers.map((fac) => (
            <span
              key={fac.id}
              className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200"
            >
              <span>{fac.name}</span>
              <button
                type="button"
                onClick={() => toggleId(fac.id)}
                className="rounded-full p-0.5 text-brand-600 hover:bg-brand-100 hover:text-brand-900"
                aria-label={`Remove ${fac.name}`}
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}

      {registeredFaculty.length === 0 ? (
        <div className="rounded-lg border border-dashed border-ink-200 bg-white px-3.5 py-4 text-center text-xs text-ink-600">
          No active registered faculty accounts were found in the system yet. Only faculty who register and have active accounts can be targeted.
        </div>
      ) : (
        <>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-ink-400"
              aria-hidden
            />
            <input
              id={`${idPrefix}-faculty-search`}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter registered faculty by name, department, or email..."
              className="block h-9 w-full rounded-lg bg-white pl-8 pr-3 text-xs text-ink-900 ring-1 ring-inset ring-ink-200 placeholder:text-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          <div className="max-h-44 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200 bg-white">
            {filteredFaculty.length === 0 ? (
              <p className="px-3.5 py-3 text-xs text-ink-500">No registered faculty match “{query}”.</p>
            ) : (
              filteredFaculty.map((fac) => {
                const checked = selectedSet.has(String(fac.id))
                return (
                  <label
                    key={fac.id}
                    htmlFor={`${idPrefix}-fac-${fac.id}`}
                    className={cn(
                      'flex cursor-pointer items-start gap-2.5 px-3 py-2 text-xs transition-colors hover:bg-ink-50',
                      checked && 'bg-brand-50/40',
                    )}
                  >
                    <input
                      id={`${idPrefix}-fac-${fac.id}`}
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleId(fac.id)}
                      className="mt-0.5 size-4 rounded border-ink-300 text-brand-700 focus:ring-brand-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-ink-900">{fac.name}</span>
                        {fac.origin && (
                          <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[10px] font-semibold text-ink-600">
                            {fac.origin}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-ink-500">
                        {fac.department ? `${fac.department} · ` : ''}
                        {fac.email}
                      </p>
                    </div>
                  </label>
                )
              })
            )}
          </div>
        </>
      )}

      {error && (
        <p className="flex items-start gap-1.5 text-[13px] font-medium text-danger-700" role="alert">
          <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  )
}

export function NoticesPage() {
  const user = useUser()
  const db = useDb()
  const toast = useToast()

  const canPublish = user.role === 'secretary' || user.role === 'dean'

  // Filter tab states
  const [publisherTab, setPublisherTab] = useState<'all' | 'published' | 'draft'>('all')
  const [recipientTab, setRecipientTab] = useState<'all' | 'notice' | 'minutes'>('all')
  const [searchQuery, setSearchQuery] = useState('')

  // Create notice state
  const [isPostOpen, setIsPostOpen] = useState(false)
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState<NoticeStatus>('published')
  const [targetAudience, setTargetAudience] = useState<NoticeAudience>('all')
  const [selectedFacultyIds, setSelectedFacultyIds] = useState<string[]>([])
  const [publishDate, setPublishDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [expiryDate, setExpiryDate] = useState('')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [content, setContent] = useState('')
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([])
  const [isPosting, setIsPosting] = useState(false)
  const [formErrors, setFormErrors] = useState<{
    category?: string
    targetUserIds?: string
    title?: string
    summary?: string
  }>({})

  // Edit notice state
  const [editingNotice, setEditingNotice] = useState<Notice | null>(null)
  const [editCategory, setEditCategory] = useState('')
  const [editStatus, setEditStatus] = useState<NoticeStatus>('published')
  const [editAudience, setEditAudience] = useState<NoticeAudience>('all')
  const [editTargetUserIds, setEditTargetUserIds] = useState<string[]>([])
  const [editPublishDate, setEditPublishDate] = useState('')
  const [editExpiryDate, setEditExpiryDate] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editSummary, setEditSummary] = useState('')
  const [editContent, setEditContent] = useState('')
  const [editFileName, setEditFileName] = useState('')
  const [editUploadedFile, setEditUploadedFile] = useState<File | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)
  const [editErrors, setEditErrors] = useState<{
    category?: string
    targetUserIds?: string
    title?: string
  }>({})

  // Delete notice state
  const [deletingNotice, setDeletingNotice] = useState<Notice | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  // View full notice modal
  const [viewingNotice, setViewingNotice] = useState<Notice | null>(null)

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), [])

  // Only active, registered faculty accounts from the live user directory
  const registeredFaculty = useMemo(
    () =>
      db.users
        .filter((entry) => entry.active && entry.role === 'faculty')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [db.users],
  )

  const facultyNameById = useMemo(
    () => new Map(registeredFaculty.map((fac) => [String(fac.id), fac.name])),
    [registeredFaculty],
  )

  useEffect(() => {
    void api.refreshNotices().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Could not load announcements from the server.'
      toast.error('Unable to Load Announcements', message)
    })
    if (canPublish) {
      void api.refreshFacultyDirectory()
    }
  }, [user.id, canPublish, toast])

  // Publisher views: categorize all notices
  const allNotices = db.notices
  const publishedCount = allNotices.filter((n) => (n.status ?? 'published') === 'published').length
  const draftCount = allNotices.filter((n) => n.status === 'draft').length

  // Filtered notices for display
  const displayedNotices = useMemo(() => {
    let list: Notice[] = []

    if (canPublish) {
      // Publisher View
      if (publisherTab === 'all') list = allNotices
      else if (publisherTab === 'published') {
        list = allNotices.filter((n) => (n.status ?? 'published') === 'published')
      } else if (publisherTab === 'draft') {
        list = allNotices.filter((n) => n.status === 'draft')
      }
    } else {
      // Recipient View: STRICT RULES
      // 1. MUST be published (never drafts)
      // 2. Publish date must be <= today
      // 3. Expiry date (if specified) must be >= today
      // 4. Target audience must match recipient's role
      list = allNotices.filter((n) => {
        const isPublished = (n.status ?? 'published') === 'published'
        if (!isPublished) return false

        const pubDateStr = (n.publishDate || n.postedAt).slice(0, 10)
        if (pubDateStr > todayStr) return false

        if (n.expiryDate && n.expiryDate.slice(0, 10) < todayStr) return false

        if (!userMatchesNoticeAudience(n, user)) return false

        if (recipientTab !== 'all' && n.kind !== recipientTab) return false

        return true
      })
    }

    const q = searchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          getNoticeCategoryLabel(n).toLowerCase().includes(q) ||
          n.summary.toLowerCase().includes(q) ||
          n.postedBy.toLowerCase().includes(q) ||
          n.postedByOffice.toLowerCase().includes(q) ||
          (n.targetUserNames ?? []).some((name) => name.toLowerCase().includes(q)) ||
          n.content?.toLowerCase().includes(q),
      )
    }

    return list
  }, [allNotices, canPublish, publisherTab, recipientTab, todayStr, searchQuery, user])

  // Handlers
  const handleOpenCreate = () => {
    setCategory('')
    setStatus('published')
    setTargetAudience('all')
    setSelectedFacultyIds([])
    setPublishDate(todayStr)
    setExpiryDate('')
    setTitle('')
    setSummary('')
    setContent('')
    setUploadedFiles([])
    setFormErrors({})
    setIsPostOpen(true)
    void api.refreshFacultyDirectory(true)
  }

  const handleSaveNotice = async (e: FormEvent, requestedStatus: NoticeStatus = status) => {
    e.preventDefault()
    setFormErrors({})

    const activeFacultyIdSet = new Set(registeredFaculty.map((f) => String(f.id)))
    const validSelectedIds = selectedFacultyIds.filter((id) => activeFacultyIdSet.has(String(id)))

    const errs: { category?: string; targetUserIds?: string; title?: string; summary?: string } = {}
    if (!category.trim()) errs.category = 'Please enter a category for this announcement.'
    if (targetAudience === 'selected_faculty' && validSelectedIds.length === 0) {
      errs.targetUserIds = 'Please select at least one active registered faculty member.'
    }
    if (!title.trim()) errs.title = 'Please enter a title for this announcement.'
    if (!summary.trim()) errs.summary = 'Please provide a brief summary of this announcement.'

    if (Object.keys(errs).length > 0) {
      setFormErrors(errs)
      return
    }

    const trimmedCategory = category.trim()
    const derivedKind = deriveKindFromCategory(trimmedCategory)
    const selectedNames =
      targetAudience === 'selected_faculty'
        ? validSelectedIds.map((id) => facultyNameById.get(String(id)) || id)
        : []

    setIsPosting(true)
    try {
      await api.postNotice(user, {
        kind: derivedKind,
        category: trimmedCategory,
        status: requestedStatus,
        targetAudience,
        targetUserIds: targetAudience === 'selected_faculty' ? validSelectedIds : [],
        targetUserNames: selectedNames,
        publishDate,
        expiryDate: expiryDate || undefined,
        title: title.trim(),
        summary: summary.trim(),
        content: content.trim() || undefined,
        fileName: uploadedFiles.map((file) => file.name).join(', ') || `${title.replace(/\s+/g, '_')}.pdf`,
        files: uploadedFiles,
      })

      if (requestedStatus === 'draft') {
        toast.info(
          'Draft Saved',
          'Announcement saved as draft. It is hidden from recipients until published.',
        )
      } else {
        const audienceDesc =
          targetAudience === 'selected_faculty'
            ? `${selectedNames.length} selected registered faculty member(s)`
            : targetAudience === 'faculty'
              ? 'All registered faculty members'
              : AUDIENCE_LABELS[targetAudience]
        toast.success(
          derivedKind === 'minutes' ? 'Minutes Published' : 'Announcement Published',
          `Announcement successfully released for: ${audienceDesc}.`,
        )
      }

      setIsPostOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Action failed.'
      toast.error('Unable to Save Announcement', msg)
    } finally {
      setIsPosting(false)
    }
  }

  const addNoticeFiles = (selectedFiles: FileList | null) => {
    if (!selectedFiles?.length) return
    const incoming = Array.from(selectedFiles)
    const remaining = MAX_NOTICE_ATTACHMENTS - uploadedFiles.length
    if (incoming.length > remaining) {
      toast.error('Attachment Limit Reached', `You can attach up to ${MAX_NOTICE_ATTACHMENTS} files per announcement.`)
    }
    if (remaining > 0) setUploadedFiles((current) => [...current, ...incoming.slice(0, remaining)])
  }

  const handleEditClick = (n: Notice) => {
    setEditingNotice(n)
    setEditCategory(getNoticeCategoryLabel(n))
    setEditStatus(n.status || 'published')
    setEditAudience(n.targetAudience || 'all')
    setEditTargetUserIds((n.targetUserIds ?? []).map(String))
    setEditPublishDate((n.publishDate || n.postedAt).slice(0, 10))
    setEditExpiryDate(n.expiryDate ? n.expiryDate.slice(0, 10) : '')
    setEditTitle(n.title)
    setEditSummary(n.summary)
    setEditContent(n.content || '')
    setEditFileName(n.fileName)
    setEditUploadedFile(null)
    setEditErrors({})
    void api.refreshFacultyDirectory(true)
  }

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault()
    if (!editingNotice) return

    const activeFacultyIdSet = new Set(registeredFaculty.map((f) => String(f.id)))
    const validSelectedIds = editTargetUserIds.filter((id) => activeFacultyIdSet.has(String(id)))

    const errs: { category?: string; targetUserIds?: string; title?: string } = {}
    if (!editCategory.trim()) errs.category = 'Please enter a category for this announcement.'
    if (editAudience === 'selected_faculty' && validSelectedIds.length === 0) {
      errs.targetUserIds = 'Please select at least one active registered faculty member.'
    }
    if (!editTitle.trim()) errs.title = 'Please enter a title for this announcement.'

    if (Object.keys(errs).length > 0) {
      setEditErrors(errs)
      toast.error('Validation Error', errs.category || errs.targetUserIds || errs.title || 'Please check the required fields.')
      return
    }
    setEditErrors({})

    const trimmedCategory = editCategory.trim()
    const derivedKind = deriveKindFromCategory(trimmedCategory)
    const selectedNames =
      editAudience === 'selected_faculty'
        ? validSelectedIds.map((id) => facultyNameById.get(String(id)) || id)
        : []

    setIsUpdating(true)
    try {
      await api.updateNotice(user, editingNotice.id, {
        kind: derivedKind,
        category: trimmedCategory,
        status: editStatus,
        targetAudience: editAudience,
        targetUserIds: editAudience === 'selected_faculty' ? validSelectedIds : [],
        targetUserNames: selectedNames,
        publishDate: editPublishDate,
        expiryDate: editExpiryDate || undefined,
        title: editTitle.trim(),
        summary: editSummary.trim(),
        content: editContent.trim() || undefined,
        fileName: editFileName.trim() || editingNotice.fileName,
      })

      toast.success(
        editStatus === 'draft' ? 'Draft Updated' : 'Announcement Updated',
        'Changes saved successfully.',
      )
      setEditingNotice(null)
      setEditErrors({})
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Update failed.'
      toast.error('Unable to Update', msg)
    } finally {
      setIsUpdating(false)
    }
  }

  const handlePublishNow = async (n: Notice) => {
    try {
      await api.publishNotice(user, n.id)
      toast.success(
        'Announcement Published',
        `"${n.title}" is now published and visible to ${formatTargetAudienceSummary(n, facultyNameById)}.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Publish failed.'
      toast.error('Unable to Publish', msg)
    }
  }

  const handleDelete = async () => {
    if (!deletingNotice) return
    setIsDeleting(true)
    try {
      await api.deleteNotice(user, deletingNotice.id)
      toast.success('Announcement Deleted', `Successfully removed "${deletingNotice.title}".`)
      setDeletingNotice(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Delete failed.'
      toast.error('Unable to Delete', msg)
    } finally {
      setIsDeleting(false)
    }
  }

  const handleMarkAsRead = async (n: Notice) => {
    try {
      await api.markNoticeRead(user, n.id)
      toast.info('Marked as Read', `Marked "${n.title}" as read.`)
    } catch (err: unknown) {
      toast.error('Unable to Mark as Read', err instanceof Error ? err.message : 'Please try again.')
    }
  }

  const getStoredAttachments = (n: Notice): NoticeAttachment[] => {
    const list = Array.isArray(n.attachments)
      ? n.attachments.filter((att) => Boolean(att?.fileName && (att.downloadUrl || att.fileUrl) && att.hasStoredAttachment !== false))
      : []
    if (list.length > 0) return list
    if (n.hasStoredAttachment && n.attachmentDownloadUrl && n.fileName) {
      return [
        {
          id: 'primary',
          fileName: n.fileName,
          downloadUrl: n.attachmentDownloadUrl,
          previewUrl: n.attachmentPreviewUrl ?? undefined,
          hasStoredAttachment: true,
        },
      ]
    }
    return []
  }

  const handleDownloadAttachment = async (att: NoticeAttachment) => {
    try {
      await downloadStoredFile(att.downloadUrl || att.fileUrl || undefined, att.fileName)
      toast.info('Attachment Downloaded', att.fileName)
    } catch (err: unknown) {
      toast.error('Download Failed', err instanceof Error ? err.message : `Could not download ${att.fileName}.`)
    }
  }

  const handleDownload = (n: Notice) => {
    const categoryLabel = getNoticeCategoryLabel(n)
    const attachedNames = getStoredAttachments(n).map((a) => a.fileName)
    downloadGeneratedPdf(
      n.title.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) + '_Summary.pdf',
      `${categoryLabel}: ${n.title}`,
      [
        'OFFICIAL COLLEGE ANNOUNCEMENT & CIRCULAR:',
        `Category: ${categoryLabel}`,
        `Title: ${n.title}`,
        `Target Audience: ${formatTargetAudienceFull(n, facultyNameById)}`,
        `Released By: ${n.postedBy} (${n.postedByOffice})`,
        `Effective Date: ${n.publishDate ? formatDate(n.publishDate) : formatDate(n.postedAt)}`,
        n.expiryDate ? `Validity End Date: ${formatDate(n.expiryDate)}` : 'Validity: Open-ended',
        ...(attachedNames.length > 0 ? [`Supporting Files: ${attachedNames.join(', ')}`] : []),
        '',
        'SUMMARY / AGENDA:',
        n.summary || 'Official announcement released through CESS DocuFlow.',
        '',
        ...(n.content ? ['DETAILED ANNOUNCEMENT BODY:', n.content, ''] : []),
        'INSTITUTIONAL RECORD CERTIFICATION:',
        'This official electronic circular was published through the MSU-Naawan CESS DocuFlow Announcements system.',
      ],
    )
    toast.info('PDF Summary Downloaded', n.title)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="College Communications & Official Releases"
        title="Notices & Announcements"
        description="Official institutional circulars, notices of meetings, approved minutes, and announcements published by the College Secretary and Dean."
        actions={
          canPublish ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={handleOpenCreate} icon={Plus}>
                Draft or Publish Announcement
              </Button>
            </div>
          ) : undefined
        }
      />

      {/* Filter and Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-3">
        {canPublish ? (
          <Segmented
            label="Notice Status Filter"
            value={publisherTab}
            onChange={(val) => setPublisherTab(val as typeof publisherTab)}
            options={[
              { value: 'all', label: `All (${allNotices.length})` },
              { value: 'published', label: `Published (${publishedCount})` },
              { value: 'draft', label: `Drafts (${draftCount})` },
            ]}
          />
        ) : user.role !== 'faculty' ? (
          <Segmented
            label="Notice Category Filter"
            value={recipientTab}
            onChange={(val) => setRecipientTab(val as typeof recipientTab)}
            options={[
              { value: 'all', label: `All Announcements (${displayedNotices.length})` },
              { value: 'notice', label: 'College Notices' },
              { value: 'minutes', label: 'Minutes of Meetings' },
            ]}
          />
        ) : null}

        <SearchFilterBar
          variant="card"
          role="search"
          aria-label="Announcements"
          hasActiveFilters={Boolean(searchQuery.trim())}
          onReset={() => setSearchQuery('')}
          resetLabel="Clear search"
        >
          <FilterSearchInput
            id="announcement-search"
            label="Search announcements"
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search by keyword, author, or office"
          />
        </SearchFilterBar>
      </div>

      {/* Announcements List */}
      {displayedNotices.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            icon={Megaphone}
            title={searchQuery.trim() ? 'No announcements match your search' : canPublish ? 'No announcements match filter' : 'No announcements for your role'}
            action={searchQuery.trim() && <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>Clear search</Button>}
          >
            {searchQuery.trim() ? 'Try another keyword, author, or office.' : canPublish
              ? 'Try switching tabs or creating a new announcement.'
              : 'Official notices, meeting minutes, and circulars targeted to your academic program or office will appear here when published.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-4">
          {displayedNotices.map((n) => {
            const isRead = n.readBy.includes(user.id)
            const isDraft = n.status === 'draft'
            const pubDateStr = (n.publishDate || n.postedAt).slice(0, 10)
            const isScheduled = (n.status ?? 'published') === 'published' && pubDateStr > todayStr
            const isExpired = n.expiryDate && n.expiryDate.slice(0, 10) < todayStr

            return (
              <Card
                key={n.id}
                className={cn(
                  'p-5 transition-all hover:shadow-card',
                  isDraft && 'border-dashed border-warning-300 bg-warning-50/20',
                  !isRead && !isDraft && 'ring-1 ring-brand-300 bg-brand-50/10',
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 max-w-3xl space-y-2">
                    {/* Status & Audience Badges */}
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={n.kind === 'notice' ? 'brand' : 'neutral'} dot={false}>
                        {getNoticeCategoryLabel(n)}
                      </Badge>

                      {/* Status Badges for Publishers */}
                      {canPublish && (
                        <>
                          {isDraft && (
                            <Badge tone="warning" dot={false}>
                              Draft (Hidden from Recipients)
                            </Badge>
                          )}
                          {isScheduled && (
                            <Badge tone="brand" dot={false}>
                              Scheduled: {formatDate(n.publishDate || n.postedAt)}
                            </Badge>
                          )}
                          {isExpired && (
                            <Badge tone="danger" dot={false}>
                              Expired on {formatDate(n.expiryDate!)}
                            </Badge>
                          )}
                          {!isDraft && !isScheduled && !isExpired && (
                            <Badge tone="success" dot={false}>
                              Published & Live
                            </Badge>
                          )}
                        </>
                      )}

                      {/* Target Audience Badge */}
                      <span
                        className="inline-flex items-center gap-1 rounded-md bg-ink-100 px-2 py-0.5 text-2xs font-semibold text-ink-800 ring-1 ring-inset ring-ink-200"
                        title={formatTargetAudienceFull(n, facultyNameById)}
                      >
                        <Users className="size-3 text-ink-500" />
                        Target: {formatTargetAudienceSummary(n, facultyNameById)}
                      </span>

                      {/* Recipient Read/Unread Badge */}
                      {!canPublish && !isRead && (
                        <span className="inline-flex items-center gap-1 rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-bold text-white uppercase tracking-wider">
                          New
                        </span>
                      )}
                    </div>

                    {/* Title */}
                    <h3 className="text-base font-bold text-ink-950">{n.title}</h3>

                    {/* Summary */}
                    {n.summary && (
                      <p className="text-xs leading-relaxed text-ink-700">{n.summary}</p>
                    )}

                    {/* Metadata & Validity Dates */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-ink-500 pt-1">
                      <span>
                        Posted by <strong>{n.postedBy}</strong> ({n.postedByOffice})
                      </span>
                      <span>
                        Release Date: <strong>{formatDate(n.publishDate || n.postedAt)}</strong>
                      </span>
                      {n.expiryDate && (
                        <span className={cn(isExpired ? 'text-danger-700 font-semibold' : 'text-ink-600')}>
                          Valid Until: <strong>{formatDate(n.expiryDate)}</strong>
                        </span>
                      )}
                    </div>

                    {/* Attachment and Full View shortcuts */}
                    <div className="flex flex-wrap items-center gap-2.5 pt-2">
                      {(() => {
                        const storedAtts = getStoredAttachments(n)
                        if (storedAtts.length > 0) {
                          return (
                            <>
                              {storedAtts.map((att, attIdx) => (
                                <div
                                  key={att.id || `${att.fileName}-${attIdx}`}
                                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-ink-50 px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-200"
                                >
                                  <FileText className="size-3.5 shrink-0 text-brand-600" />
                                  <span className="truncate max-w-[200px] sm:max-w-xs">{att.fileName}</span>
                                  <button
                                    type="button"
                                    onClick={() => void handleDownloadAttachment(att)}
                                    className="ml-1 shrink-0 text-brand-700 hover:underline inline-flex items-center gap-0.5"
                                  >
                                    <Download className="size-3" /> Download
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                onClick={() => handleDownload(n)}
                                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50 transition"
                              >
                                <Download className="size-3 text-brand-600" /> PDF Summary
                              </button>
                            </>
                          )
                        }
                        if (n.fileName) {
                          return (
                            <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-ink-50 px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-200">
                              <FileText className="size-3.5 shrink-0 text-brand-600" />
                              <span className="truncate max-w-[200px] sm:max-w-xs">{n.fileName}</span>
                              <button
                                type="button"
                                onClick={() => handleDownload(n)}
                                className="ml-1 shrink-0 text-brand-700 hover:underline inline-flex items-center gap-0.5"
                              >
                                <Download className="size-3" /> Download PDF
                              </button>
                            </div>
                          )
                        }
                        return (
                          <button
                            type="button"
                            onClick={() => handleDownload(n)}
                            className="inline-flex items-center gap-1 rounded-lg bg-ink-50 px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-200 hover:bg-ink-100 transition"
                          >
                            <Download className="size-3 text-brand-600" /> Download PDF Summary
                          </button>
                        )
                      })()}

                      {n.content && (
                        <button
                          type="button"
                          onClick={() => setViewingNotice(n)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
                        >
                          <Eye className="size-3.5" /> Read Full Announcement
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Right Actions */}
                  <div className="flex flex-col items-end gap-2.5 sm:flex-row sm:items-center">
                    <span
                      className="text-2xs text-ink-400 whitespace-nowrap"
                      title={formatDateTime(n.postedAt)}
                    >
                      {timeAgo(n.postedAt)}
                    </span>

                    {/* Publisher action controls */}
                    {canPublish && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isDraft && (
                          <button
                            type="button"
                            onClick={() => handlePublishNow(n)}
                            className="inline-flex items-center gap-1 rounded-lg bg-success-600 px-2.5 py-1 text-xs font-semibold text-white shadow-xs hover:bg-success-700 transition"
                            title="Publish announcement now"
                          >
                            <Send className="size-3.5" />
                            <span>Publish Now</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleEditClick(n)}
                          className="inline-flex items-center gap-1 rounded-lg border border-ink-200 bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 shadow-2xs hover:bg-ink-50 transition"
                          title="Edit announcement"
                        >
                          <Pencil className="size-3.5 text-ink-500" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingNotice(n)}
                          className="inline-flex items-center gap-1 rounded-lg border border-danger-200 bg-white px-2.5 py-1 text-xs font-semibold text-danger-700 shadow-2xs hover:bg-danger-50 transition"
                          title="Delete announcement"
                        >
                          <Trash2 className="size-3.5 text-danger-600" />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}

                    {/* Recipient read status toggle */}
                    {!canPublish && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isRead ? (
                          <button
                            type="button"
                            onClick={() => handleMarkAsRead(n)}
                            className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-1 text-2xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 transition"
                            title="Mark this announcement as read"
                          >
                            <CheckCircle2 className="size-3.5 text-brand-600" />
                            <span>Mark as Read</span>
                          </button>
                        ) : (
                          <span className="text-2xs text-ink-400 flex items-center gap-1">
                            <CheckCircle2 className="size-3 text-emerald-600" /> Read
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}

      {/* Create / Publish Announcement Dialog */}
      <Dialog
        open={isPostOpen}
        onClose={() => {
          setIsPostOpen(false)
          setFormErrors({})
        }}
        size="lg"
        title="Draft or Publish Announcement"
        description="Draft or officially release institutional notices and meeting minutes with designated target audiences and active dates."
        busy={isPosting}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setIsPostOpen(false)
                setFormErrors({})
              }}
              disabled={isPosting}
            >
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={(e) => {
                setStatus('draft')
                void handleSaveNotice(e, 'draft')
              }}
              loading={isPosting && status === 'draft'}
              icon={FileText}
            >
              Save as Draft
            </Button>
            <Button
              onClick={(e) => {
                setStatus('published')
                void handleSaveNotice(e, 'published')
              }}
              loading={isPosting && status === 'published'}
              icon={Send}
            >
              Publish Announcement
            </Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={handleSaveNotice}>
          <datalist id="notice-category-suggestions">
            {CATEGORY_SUGGESTIONS.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Category"
              required
              hint="Type any custom category or choose from common institutional suggestions"
              error={formErrors.category}
            >
              <Input
                type="text"
                list="notice-category-suggestions"
                maxLength={100}
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value)
                  if (formErrors.category) setFormErrors((p) => ({ ...p, category: undefined }))
                }}
                placeholder="e.g. Official College Notice, Minutes of Meeting..."
                required
              />
            </Field>

            <Field
              label="Target Audience"
              required
              hint="Only active registered accounts in this audience will see and receive notifications for this announcement"
            >
              <Select
                value={targetAudience}
                onChange={(e) => {
                  const next = e.target.value as NoticeAudience
                  setTargetAudience(next)
                  if (next !== 'selected_faculty') {
                    setSelectedFacultyIds([])
                    if (formErrors.targetUserIds) {
                      setFormErrors((p) => ({ ...p, targetUserIds: undefined }))
                    }
                  }
                }}
              >
                <option value="all">All College Community</option>
                <option value="faculty">All Faculty</option>
                <option value="selected_faculty">Specific Faculty Members</option>
                <option value="reviewers">Reviewing Offices & Evaluators</option>
                <option value="staff">Administrative Staff</option>
              </Select>
            </Field>
          </div>

          {targetAudience === 'faculty' && (
            <div className="flex items-start gap-2 rounded-xl bg-brand-50/60 px-3.5 py-2.5 text-xs text-brand-900 ring-1 ring-inset ring-brand-200/80">
              <Users className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
              <span>
                {registeredFaculty.length > 0 ? (
                  <>
                    <strong>All Registered Faculty:</strong> Only the{' '}
                    <strong>{registeredFaculty.length}</strong> active faculty member
                    {registeredFaculty.length === 1 ? '' : 's'} registered in CESS DocuFlow will see this
                    announcement and receive notifications.
                  </>
                ) : (
                  <>
                    <strong>All Registered Faculty:</strong> Only active faculty members who have registered in
                    CESS DocuFlow will see this announcement and receive notifications.
                  </>
                )}
              </span>
            </div>
          )}

          {targetAudience === 'selected_faculty' && (
            <FacultyRecipientPicker
              idPrefix="create-notice"
              registeredFaculty={registeredFaculty}
              selectedIds={selectedFacultyIds}
              onChange={(nextIds) => {
                setSelectedFacultyIds(nextIds)
                if (formErrors.targetUserIds && nextIds.length > 0) {
                  setFormErrors((p) => ({ ...p, targetUserIds: undefined }))
                }
              }}
              error={formErrors.targetUserIds}
            />
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Effective Publish Date" required hint="Recipients will not see this before this date">
              <Input
                type="date"
                value={publishDate}
                onChange={(e) => setPublishDate(e.target.value)}
                required
              />
            </Field>

            <Field label="Expiration Date (Optional)" hint="Leave empty for open-ended announcements">
              <Input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                min={publishDate}
              />
            </Field>
          </div>

          <Field label="Announcement Title" required error={formErrors.title}>
            <Input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                if (formErrors.title) setFormErrors((p) => ({ ...p, title: undefined }))
              }}
              placeholder="e.g. Schedule of Midterm Examination Grade Submissions..."
              required
            />
          </Field>

          <Field label="Summary / Agenda Overview" required error={formErrors.summary}>
            <Textarea
              rows={2}
              value={summary}
              onChange={(e) => {
                setSummary(e.target.value)
                if (formErrors.summary) setFormErrors((p) => ({ ...p, summary: undefined }))
              }}
              placeholder="Brief summary displayed on announcement feed..."
              required
            />
          </Field>

          <Field label="Detailed Body / Resolution Content (Optional)">
            <Textarea
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Full text of the notice, resolution, or meeting agenda items..."
            />
          </Field>

          <div className="space-y-2">
            <label className="flex items-center justify-between gap-2 text-sm font-semibold text-ink-800">
              <span className="inline-flex items-center gap-1.5">
                <Paperclip className="size-4 text-brand-700" aria-hidden />
                <span>Attach Supporting Document</span>
              </span>
              <span className="text-xs font-normal text-ink-500">Optional</span>
            </label>

            {uploadedFiles.map((file, index) => (
              <div key={`${file.name}-${file.lastModified}-${index}`} className="flex min-w-0 items-center gap-3 rounded-xl bg-brand-50/70 p-3 ring-1 ring-inset ring-brand-200">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-600 text-white shadow-2xs">
                  <FileText className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-brand-950">{file.name}</p>
                  <p className="text-xs text-brand-700/80">{Math.max(1, Math.round(file.size / 1024))} KB</p>
                </div>
                <button
                  type="button"
                  onClick={() => setUploadedFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}
                  className="grid size-7 shrink-0 place-items-center rounded-lg text-ink-500 transition-colors hover:bg-danger-50 hover:text-danger-600"
                  title={`Remove ${file.name}`}
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ))}
            {uploadedFiles.length < MAX_NOTICE_ATTACHMENTS && (
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-ink-200 bg-ink-50/40 p-4 text-center transition-all hover:border-brand-400 hover:bg-brand-50/20">
                <UploadCloud className="size-5 shrink-0 text-brand-600" aria-hidden />
                <span className="text-xs font-bold text-brand-700">
                  {uploadedFiles.length ? 'Add more files' : 'Click to select supporting files'}
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                  className="sr-only"
                  onChange={(e) => {
                    addNoticeFiles(e.currentTarget.files)
                    e.currentTarget.value = ''
                  }}
                />
              </label>
            )}
            <p className="text-[11px] text-ink-500">
              PDF, Word, or image files · up to {MAX_NOTICE_ATTACHMENTS} files · {uploadedFiles.length} selected
            </p>
          </div>
        </form>
      </Dialog>

      {/* Edit Announcement Dialog */}
      <Dialog
        open={!!editingNotice}
        onClose={() => {
          setEditingNotice(null)
          setEditErrors({})
        }}
        size="lg"
        title="Edit Announcement"
        description="Update publishing status, audience routing, active dates, or announcement contents."
        busy={isUpdating}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setEditingNotice(null)
                setEditErrors({})
              }}
              disabled={isUpdating}
            >
              Cancel
            </Button>
            <Button onClick={handleUpdate} loading={isUpdating}>
              Save Changes
            </Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={handleUpdate}>
          <datalist id="edit-notice-category-suggestions">
            {CATEGORY_SUGGESTIONS.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Category"
              required
              hint="Type any custom category or choose from common institutional suggestions"
              error={editErrors.category}
            >
              <Input
                type="text"
                list="edit-notice-category-suggestions"
                maxLength={100}
                value={editCategory}
                onChange={(e) => {
                  setEditCategory(e.target.value)
                  if (editErrors.category) setEditErrors((p) => ({ ...p, category: undefined }))
                }}
                placeholder="e.g. Official College Notice, Minutes of Meeting..."
                required
              />
            </Field>

            <Field label="Publishing Status" required>
              <Select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as NoticeStatus)}
              >
                <option value="published">Published (Visible to audience)</option>
                <option value="draft">Draft (Hidden from recipients)</option>
              </Select>
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Target Audience"
              required
              hint="Only active registered accounts in this audience will see and receive notifications for this announcement"
            >
              <Select
                value={editAudience}
                onChange={(e) => {
                  const next = e.target.value as NoticeAudience
                  setEditAudience(next)
                  if (next !== 'selected_faculty') {
                    setEditTargetUserIds([])
                    if (editErrors.targetUserIds) {
                      setEditErrors((p) => ({ ...p, targetUserIds: undefined }))
                    }
                  }
                }}
              >
                <option value="all">All College Community</option>
                <option value="faculty">All Faculty</option>
                <option value="selected_faculty">Specific Faculty Members</option>
                <option value="reviewers">Reviewing Offices & Evaluators</option>
                <option value="staff">Administrative Staff</option>
              </Select>
            </Field>

            <Field label="Effective Publish Date" required>
              <Input
                type="date"
                value={editPublishDate}
                onChange={(e) => setEditPublishDate(e.target.value)}
                required
              />
            </Field>
          </div>

          {editAudience === 'faculty' && (
            <div className="flex items-start gap-2 rounded-xl bg-brand-50/60 px-3.5 py-2.5 text-xs text-brand-900 ring-1 ring-inset ring-brand-200/80">
              <Users className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
              <span>
                {registeredFaculty.length > 0 ? (
                  <>
                    <strong>All Registered Faculty:</strong> Only the{' '}
                    <strong>{registeredFaculty.length}</strong> active faculty member
                    {registeredFaculty.length === 1 ? '' : 's'} registered in CESS DocuFlow will see this
                    announcement and receive notifications.
                  </>
                ) : (
                  <>
                    <strong>All Registered Faculty:</strong> Only active faculty members who have registered in
                    CESS DocuFlow will see this announcement and receive notifications.
                  </>
                )}
              </span>
            </div>
          )}

          {editAudience === 'selected_faculty' && (
            <FacultyRecipientPicker
              idPrefix="edit-notice"
              registeredFaculty={registeredFaculty}
              selectedIds={editTargetUserIds}
              onChange={(nextIds) => {
                setEditTargetUserIds(nextIds)
                if (editErrors.targetUserIds && nextIds.length > 0) {
                  setEditErrors((p) => ({ ...p, targetUserIds: undefined }))
                }
              }}
              error={editErrors.targetUserIds}
            />
          )}

          <Field label="Expiration Date (Optional)">
            <Input
              type="date"
              value={editExpiryDate}
              onChange={(e) => setEditExpiryDate(e.target.value)}
            />
          </Field>

          <Field label="Announcement Title" required error={editErrors.title}>
            <Input
              type="text"
              value={editTitle}
              onChange={(e) => {
                setEditTitle(e.target.value)
                if (editErrors.title) setEditErrors((p) => ({ ...p, title: undefined }))
              }}
              required
            />
          </Field>

          <Field label="Summary / Agenda Overview" required>
            <Textarea
              rows={2}
              value={editSummary}
              onChange={(e) => setEditSummary(e.target.value)}
              required
            />
          </Field>

          <Field label="Detailed Body / Resolution Content (Optional)">
            <Textarea
              rows={4}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
            />
          </Field>

          <div className="space-y-1.5">
            <label className="flex items-center justify-between gap-2 text-sm font-semibold text-ink-800">
              <span className="inline-flex items-center gap-1.5">
                <Paperclip className="size-4 text-brand-700" aria-hidden />
                <span>Attach Supporting Document</span>
              </span>
              <span className="text-xs font-normal text-ink-500">Optional</span>
            </label>

            {editFileName ? (
              <div className="flex items-center justify-between rounded-xl bg-brand-50/70 p-3 ring-1 ring-inset ring-brand-200">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-600 text-white shadow-2xs">
                    <FileText className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-brand-950">{editFileName}</p>
                    <p className="text-xs text-brand-700/80">
                      {editUploadedFile ? `${Math.round(editUploadedFile.size / 1024)} KB` : 'Attached Official Document'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="cursor-pointer rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50 transition-colors">
                    <span>Replace</span>
                    <input
                      type="file"
                      accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) {
                          setEditUploadedFile(file)
                          setEditFileName(file.name)
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setEditFileName('')
                      setEditUploadedFile(null)
                    }}
                    className="grid size-7 place-items-center rounded-lg text-ink-500 hover:bg-danger-50 hover:text-danger-600 transition-colors"
                    title="Remove attached file"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </div>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-ink-200 bg-ink-50/40 p-5 text-center cursor-pointer hover:border-brand-400 hover:bg-brand-50/20 transition-all">
                <UploadCloud className="size-8 text-brand-600 mb-2" aria-hidden />
                <span className="text-xs font-bold text-brand-700">
                  Click to select file or drag &amp; drop here
                </span>
                <span className="mt-1 text-[11px] text-ink-500">
                  PDF, Word (.docx), or images up to 25 MB
                </span>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) {
                      setEditUploadedFile(file)
                      setEditFileName(file.name)
                    }
                  }}
                />
              </label>
            )}
          </div>
        </form>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={!!deletingNotice}
        onClose={() => setDeletingNotice(null)}
        size="sm"
        title="Delete Announcement?"
        description={
          deletingNotice
            ? `Are you sure you want to delete "${deletingNotice.title}"? This will permanently remove it from the college announcements repository.`
            : undefined
        }
        busy={isDeleting}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeletingNotice(null)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDelete} loading={isDeleting} icon={Trash2}>
              Delete Announcement
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-600">
          This action cannot be undone. All recorded read statuses and circular logs for this notice will be erased.
        </p>
      </Dialog>

      {/* Full Notice Content Inspection Dialog */}
      {viewingNotice && (
        <Dialog
          open={!!viewingNotice}
          onClose={() => setViewingNotice(null)}
          size="lg"
          title={viewingNotice.title}
          description={`Released by ${viewingNotice.postedBy} (${viewingNotice.postedByOffice}) · ${formatDate(viewingNotice.publishDate || viewingNotice.postedAt)}`}
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <Button
                variant="secondary"
                icon={Download}
                onClick={() => handleDownload(viewingNotice)}
              >
                Download PDF Summary
              </Button>
              <Button variant="primary" onClick={() => setViewingNotice(null)}>
                Close
              </Button>
            </div>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={viewingNotice.kind === 'notice' ? 'brand' : 'neutral'} dot={false}>
                {getNoticeCategoryLabel(viewingNotice)}
              </Badge>
              <Badge tone={AUDIENCE_TONES[viewingNotice.targetAudience || 'all']} dot={false}>
                Target: {formatTargetAudienceSummary(viewingNotice, facultyNameById)}
              </Badge>
              {viewingNotice.expiryDate && (
                <span className="text-2xs text-ink-500">
                  Valid Until: {formatDate(viewingNotice.expiryDate)}
                </span>
              )}
            </div>

            {viewingNotice.targetAudience === 'selected_faculty' &&
              resolveNoticeTargetFacultyNames(viewingNotice, facultyNameById).length > 0 && (
                <div className="rounded-xl border border-brand-200/70 bg-brand-50/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-brand-900">
                    Targeted Registered Faculty Recipients:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {resolveNoticeTargetFacultyNames(viewingNotice, facultyNameById).map((name) => (
                      <span
                        key={name}
                        className="inline-flex items-center rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-brand-800 ring-1 ring-inset ring-brand-200"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

            <div className="rounded-xl bg-ink-50 p-3.5 text-xs text-ink-800 leading-relaxed ring-1 ring-inset ring-ink-100">
              <p className="font-semibold text-ink-950 mb-1">Executive Summary:</p>
              <p>{viewingNotice.summary}</p>
            </div>

            {viewingNotice.content && (
              <div className="space-y-2 pt-2 border-t border-ink-100">
                <p className="font-bold text-ink-900 text-xs">Official Resolution & Full Body:</p>
                <div className="rounded-xl border border-ink-200 bg-white p-4 text-xs text-ink-800 leading-relaxed whitespace-pre-wrap font-sans">
                  {viewingNotice.content}
                </div>
              </div>
            )}

            {getStoredAttachments(viewingNotice).length > 0 && (
              <div className="space-y-2 pt-2 border-t border-ink-100">
                <p className="font-bold text-ink-900 text-xs">Attached Supporting Files:</p>
                <div className="flex flex-wrap gap-2">
                  {getStoredAttachments(viewingNotice).map((att, idx) => (
                    <button
                      key={att.id || `${att.fileName}-${idx}`}
                      type="button"
                      onClick={() => void handleDownloadAttachment(att)}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 transition"
                    >
                      <Download className="size-3.5 shrink-0" />
                      <span className="truncate max-w-[240px] sm:max-w-xs">{att.fileName}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  )
}
