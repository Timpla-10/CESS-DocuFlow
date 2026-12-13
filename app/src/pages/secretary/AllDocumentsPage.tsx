import { downloadStoredFile, uploadDocumentTypeFile } from '../../lib/storedFiles'
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckSquare,
  Download,
  Edit3,
  FilePlus2,
  FileText,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  GraduationCap,
  Info,
  MapPin,
  School,
  Square,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useState, useRef, type ChangeEvent, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import {
  DelayedBadge,
  DocumentList,
  FilterBar,
  StatusBadge,
  WaitingTime,
  useDocumentFilters,
  type Filters,
} from '../../components/documents'
import { Field, Input, Select, Textarea } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Badge, Button, Card, EmptyState, PageHeader, Segmented, Tooltip, cn } from '../../components/ui'
import {
  OFFICE_LABEL,
  SHORT_OFFICE_LABEL,
  controlNumber,
  currentFiscalYear,
  docAcademicYear,
  revisionLabel,
} from '../../content/language'
import { isCustomDocumentType } from '../../data/customDocumentTypes'
import { availableInUnit } from '../../data/documentTypeUnit'
import { MAX_FILE_MB } from '../../data/engine'
import { isDelayed, userById, visibleDocuments } from '../../data/selectors'
import { api, useDb } from '../../data/store'
import type { DocumentFolder, DocumentType, FolderCategory } from '../../data/types'
import { formatDate } from '../../lib/time'

import { downloadFolderForm } from '../../lib/folderForms'
import { CreateDocumentFolderDialog } from './CreateDocumentFolderDialog'

const FOLDER_CATEGORY_LABELS: Record<FolderCategory, { label: string; tone: 'brand' | 'success' | 'warning' | 'neutral' | 'danger' }> = {
  academic: { label: 'Academic Curriculum', tone: 'brand' },
  administrative: { label: 'Administrative & HR', tone: 'neutral' },
  accreditation: { label: 'Accreditation Quality', tone: 'warning' },
  financial: { label: 'Financial & Grants', tone: 'success' },
  general: { label: 'General Repository', tone: 'brand' },
}

export function AllDocumentsPage() {
  const user = useUser()
  const db = useDb()
  const toast = useToast()

  useEffect(() => {
    void api.refreshDocumentCatalog()
    void api.refreshDocuments(user).catch((error: unknown) => {
      toast.error('Document Sync Failed', error instanceof Error ? error.message : 'Could not load shared document requests.')
    })
  }, [user, toast])

  // Base list of unarchived documents
  const allActiveDocs = visibleDocuments(db, user).filter((d) => !d.archived)

  // Unit split: CESS vs IDS (REQ-PM-FEEDBACK-4)
  const [unitTab, setUnitTab] = useState<'CESS' | 'IDS'>('CESS')
  const unitDocs = allActiveDocs.filter((d) => (d.origin ?? 'CESS') === unitTab)

  // Secondary view: Folders vs Table
  const [viewMode, setViewMode] = useState<'folders' | 'table'>('folders')
  const [selectedFolderTypeId, setSelectedFolderTypeId] = useState<string | null>(null)
  const [folderDetailTab, setFolderDetailTab] = useState<'submissions' | 'setup'>('submissions')

  // FilterBar state for Table View
  const { filters, setFilters, result, active, clear } = useDocumentFilters(db, unitDocs, 'oldest')

  const unitTypes = db.documentTypes.filter((type) => availableInUnit(type, unitTab))

  const selectedFolderType: DocumentType | undefined = unitTypes.find(
    (t) => t.id === selectedFolderTypeId,
  )

  // Switch tab for Student vs Faculty folders (Requested by College Secretary)
  const [folderAudienceTab, setFolderAudienceTab] = useState<'student' | 'faculty' | 'all'>('all')

  const studentTypes = unitTypes.filter((t) => t.audience === 'student')
  const facultyTypes = unitTypes.filter((t) => t.audience === 'faculty')

  const displayedTypes =
    folderAudienceTab === 'student'
      ? studentTypes
      : folderAudienceTab === 'faculty'
        ? facultyTypes
        : unitTypes

  // Create Document Folder Modal State (Requested by College Secretary)
  const [isCreateDocFolderOpen, setIsCreateDocFolderOpen] = useState(false)
  // PB-58: Custom Repository Folders State
  const [folderSubTab, setFolderSubTab] = useState<'categories' | 'custom'>('categories')
  const [selectedCustomFolderId, setSelectedCustomFolderId] = useState<string | null>(null)

  const customFolders = (db.folders || []).filter(
    (f) => !f.origin || f.origin === unitTab,
  )
  const selectedCustomFolder = customFolders.find((f) => f.id === selectedCustomFolderId)

  // Create folder modal state
  const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [newFolderCategory, setNewFolderCategory] = useState<FolderCategory>('academic')
  const [newFolderPurpose, setNewFolderPurpose] = useState('')
  const [newFolderDescription, setNewFolderDescription] = useState('')
  const [createFolderBusy, setCreateFolderBusy] = useState(false)

  // Edit / Rename folder modal state
  const [editingFolder, setEditingFolder] = useState<DocumentFolder | null>(null)
  const [editFolderName, setEditFolderName] = useState('')
  const [editFolderCategory, setEditFolderCategory] = useState<FolderCategory>('academic')
  const [editFolderPurpose, setEditFolderPurpose] = useState('')
  const [editFolderDescription, setEditFolderDescription] = useState('')
  const [editFolderBusy, setEditFolderBusy] = useState(false)

  // Delete folder state
  const [deletingFolder, setDeletingFolder] = useState<DocumentFolder | null>(null)
  const [deleteFolderBusy, setDeleteFolderBusy] = useState(false)

  // Multi-select folder management state (Archive or Remove selected folders)
  const [isFolderSelectMode, setIsFolderSelectMode] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([])
  const [confirmFolderAction, setConfirmFolderAction] = useState<'archive' | 'remove' | null>(null)
  const [archiveFiscalYearMode, setArchiveFiscalYearMode] = useState<'auto' | 'current'>('auto')
  const [folderActionBusy, setFolderActionBusy] = useState(false)

  const currentFY = currentFiscalYear()
  const selectedFolderSet = new Set(selectedFolderIds)
  const activeDocsInSelectedFolders = db.documents.filter((doc) => {
    if (doc.archived || selectedFolderSet.size === 0) return false
    if (folderSubTab === 'categories') {
      return selectedFolderSet.has(doc.typeId) && (doc.origin ?? 'CESS') === unitTab
    }
    return !!doc.folderId && selectedFolderSet.has(doc.folderId)
  })
  const mismatchedYearDocs = activeDocsInSelectedFolders.filter((doc) => docAcademicYear(doc) !== currentFY)
  const detectedArchiveYears = Array.from(new Set(activeDocsInSelectedFolders.map((doc) => docAcademicYear(doc))))
    .sort()
    .reverse()

  const activeFolderIds =
    folderSubTab === 'categories'
      ? displayedTypes.filter((t) => !isCustomDocumentType(t.id)).map((t) => t.id)
      : customFolders.map((f) => f.id)

  const allVisibleFoldersSelected =
    activeFolderIds.length > 0 && activeFolderIds.every((id) => selectedFolderIds.includes(id))

  const toggleFolderSelection = (id: string) => {
    setSelectedFolderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const toggleSelectAllFolders = () => {
    if (allVisibleFoldersSelected) {
      setSelectedFolderIds([])
    } else {
      setSelectedFolderIds(activeFolderIds)
    }
  }

  const handleConfirmFolderAction = async () => {
    if (!confirmFolderAction || selectedFolderIds.length === 0) return
    setFolderActionBusy(true)
    try {
      if (confirmFolderAction === 'archive') {
        const { count, fiscalYears } = api.archiveFolderDocuments(
          user,
          folderSubTab === 'categories'
            ? { typeIds: selectedFolderIds, origin: unitTab, fiscalYearMode: archiveFiscalYearMode }
            : { folderIds: selectedFolderIds, fiscalYearMode: archiveFiscalYearMode },
        )
        const fyLabel = fiscalYears.length > 0 ? fiscalYears.map((y) => `AY ${y}`).join(', ') : `AY ${currentFY}`
        toast.success(
          'Folders Archived',
          count > 0
            ? `Archived ${count} active record(s) from ${selectedFolderIds.length} selected folder(s) under ${fyLabel}.`
            : `No active records were found in the ${selectedFolderIds.length} selected folder(s).`,
        )
      } else {
        if (folderSubTab === 'categories') {
          const protectedCount = selectedFolderIds.filter((id) => isCustomDocumentType(id)).length
          const removed = await api.removeDocumentTypeFolders(user, selectedFolderIds)
          if (removed > 0) {
            toast.success(
              'Folders Removed',
              `Removed ${removed} folder(s)${protectedCount > 0 ? ' (the system "Others" folder was kept)' : ''}.`,
            )
          } else {
            toast.info('Protected Folder', 'The system "Others" folder cannot be removed.')
          }
        } else {
          let removed = 0
          for (const id of selectedFolderIds) {
            const folder = customFolders.find((f) => f.id === id)
            if (folder && !folder.isSystem) {
              await api.deleteDocumentFolder(user, id)
              removed++
            }
          }
          toast.success('Folders Removed', `Removed ${removed} custom repository folder(s).`)
        }
      }
      setConfirmFolderAction(null)
      setArchiveFiscalYearMode('auto')
      setIsFolderSelectMode(false)
      setSelectedFolderIds([])
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Folder action failed.'
      toast.error('Action Failed', msg)
    } finally {
      setFolderActionBusy(false)
    }
  }

  // Assign document to folder state
  const [isAssignDocOpen, setIsAssignDocOpen] = useState(false)
  const [assignDocId, setAssignDocId] = useState('')
  const [assignDocBusy, setAssignDocBusy] = useState(false)

  const canManageFolder = (folder: DocumentFolder) => {
    if (user.role === 'secretary' || user.role === 'dean') return true
    return folder.createdBy === user.id
  }

  const canDeleteFolder = (folder: DocumentFolder) => {
    if (folder.isSystem) return false
    if (user.role === 'secretary' || user.role === 'dean') return true
    return folder.createdBy === user.id
  }

  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault()
    if (!newFolderName.trim()) {
      toast.error('Folder Name Required', 'Please enter a name for the folder.')
      return
    }
    setCreateFolderBusy(true)
    try {
      await api.createDocumentFolder(user, {
        name: newFolderName.trim(),
        category: newFolderCategory,
        purpose: newFolderPurpose.trim() || undefined,
        description: newFolderDescription.trim() || undefined,
        origin: unitTab,
      })
      toast.success('Folder Created', `Successfully created repository folder "${newFolderName.trim()}".`)
      setIsCreateFolderOpen(false)
      setNewFolderName('')
      setNewFolderPurpose('')
      setNewFolderDescription('')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create folder.'
      toast.error('Creation Failed', msg)
    } finally {
      setCreateFolderBusy(false)
    }
  }

  const handleEditFolder = async (e: FormEvent) => {
    e.preventDefault()
    if (!editingFolder) return
    if (!editFolderName.trim()) {
      toast.error('Folder Name Required', 'Please enter a valid folder name.')
      return
    }
    setEditFolderBusy(true)
    try {
      await api.renameDocumentFolder(user, editingFolder.id, {
        name: editFolderName.trim(),
        category: editFolderCategory,
        purpose: editFolderPurpose.trim() || undefined,
        description: editFolderDescription.trim() || undefined,
      })
      toast.success('Folder Updated', `Updated folder "${editFolderName.trim()}".`)
      setEditingFolder(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update folder.'
      toast.error('Update Failed', msg)
    } finally {
      setEditFolderBusy(false)
    }
  }

  const handleDeleteFolder = async () => {
    if (!deletingFolder) return
    setDeleteFolderBusy(true)
    try {
      await api.deleteDocumentFolder(user, deletingFolder.id)
      toast.success('Folder Deleted', `Folder "${deletingFolder.name}" was successfully removed.`)
      if (selectedCustomFolderId === deletingFolder.id) {
        setSelectedCustomFolderId(null)
      }
      setDeletingFolder(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete folder.'
      toast.error('Delete Failed', msg)
    } finally {
      setDeleteFolderBusy(false)
    }
  }

  const handleAssignDocToFolder = async (e: FormEvent) => {
    e.preventDefault()
    if (!selectedCustomFolderId || !assignDocId) {
      toast.error('Selection Required', 'Please select a document to file into this folder.')
      return
    }
    setAssignDocBusy(true)
    try {
      await api.moveDocumentToFolder(user, assignDocId, selectedCustomFolderId)
      toast.success('Document Filed', 'Successfully assigned document to this repository folder.')
      setIsAssignDocOpen(false)
      setAssignDocId('')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to assign document.'
      toast.error('Assignment Failed', msg)
    } finally {
      setAssignDocBusy(false)
    }
  }

  const handleRemoveFromFolder = async (docId: string) => {
    try {
      await api.moveDocumentToFolder(user, docId, null)
      toast.info('Document Removed', 'Document moved back to root repository.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to remove document.'
      toast.error('Removal Failed', msg)
    }
  }

  const templateInputRef = useRef<HTMLInputElement>(null)

  const handleUploadTemplate = async (
    e: ChangeEvent<HTMLInputElement>,
    docType: DocumentType,
  ) => {
    const file = e.target.files?.[0]
    if (!file) return
    const sizeKb = Math.round(file.size / 1024)
    if (!/\.docx?$/i.test(file.name) || !file.size || sizeKb > MAX_FILE_MB * 1024) {
      toast.error('Choose a Word document', `Please upload a non-empty .doc or .docx file smaller than ${MAX_FILE_MB} MB.`)
      return
    }
    try {
      const uploaded = await uploadDocumentTypeFile(file, 'template')
      await api.saveDocumentType(user, {
        ...docType,
        templateName: uploaded.fileName,
        templateUrl: uploaded.fileUrl,
      })
      toast.success(
        'Template Updated',
        `Successfully uploaded "${file.name}" as the official template for ${docType.name}.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update template.'
      toast.error('Update Failed', msg)
    } finally {
      e.target.value = ''
    }
  }

  const cessCount = allActiveDocs.filter((d) => (d.origin ?? 'CESS') === 'CESS').length
  const idsCount = allActiveDocs.filter((d) => d.origin === 'IDS').length

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Active Repository & Task Management"
        title="All Documents"
        description="Browse document folders and active requests by unit."
        actions={
          <Button
            variant="primary"
            onClick={() => setIsCreateDocFolderOpen(true)}
            icon={FolderPlus}
          >
            Create Folder
          </Button>
        }
      />

      {/* PRIMARY UNIT TABS: CESS vs. IDS (REQ-PM-FEEDBACK-4) */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink-100 pb-4">
        <Segmented<'CESS' | 'IDS'>
          label="Select Unit"
          value={unitTab}
          onChange={(newUnit) => {
            setUnitTab(newUnit)
            setFilters({ ...filters, type: '' })
            setSelectedFolderTypeId(null) // reset folder drill-down when switching unit
            setSelectedCustomFolderId(null)
            setIsFolderSelectMode(false)
            setSelectedFolderIds([])
          }}
          options={[
            {
              value: 'CESS',
              label: 'CESS Documents (College)',
              icon: Building2,
              count: cessCount,
            },
            {
              value: 'IDS',
              label: 'IDS Documents',
              icon: School,
              count: idsCount,
            },
          ]}
        />

        {!selectedFolderTypeId && !selectedCustomFolderId && (
          <Segmented<'folders' | 'table'>
            label="Repository Layout"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'folders', label: 'Folders & Repositories', count: unitTypes.length + customFolders.length },
              { value: 'table', label: 'Full Registry Table', count: unitDocs.length },
            ]}
          />
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* CASE A: A Custom Repository Folder is Opened (PB-58)               */}
      {/* ------------------------------------------------------------------ */}
      {selectedCustomFolder ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSelectedCustomFolderId(null)}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:text-brand-900 transition-colors"
            >
              <ArrowLeft className="size-4" aria-hidden /> Back to all {unitTab} folders
            </button>
            <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
              <span
                className="cursor-pointer hover:underline"
                onClick={() => setSelectedCustomFolderId(null)}
              >
                Custom Repository Folders
              </span>
              <span>/</span>
              <span className="font-bold text-ink-900">{selectedCustomFolder.name}</span>
            </div>
          </div>

          {/* Custom Folder Details Banner */}
          <Card className="overflow-hidden border-brand-200 bg-gradient-to-b from-brand-50/60 to-white">
            <div className="p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-2xl">
                  <div className="flex items-center gap-2.5">
                    <div className="flex size-11 items-center justify-center rounded-xl bg-brand-600 text-white shadow-xs">
                      <FolderOpen className="size-6" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge
                          tone={FOLDER_CATEGORY_LABELS[selectedCustomFolder.category]?.tone || 'brand'}
                          dot={false}
                          className="capitalize"
                        >
                          {FOLDER_CATEGORY_LABELS[selectedCustomFolder.category]?.label || selectedCustomFolder.category}
                        </Badge>
                        {selectedCustomFolder.isSystem && (
                          <Badge tone="neutral" dot={false}>System Protected</Badge>
                        )}
                        {selectedCustomFolder.origin && (
                          <Badge tone={selectedCustomFolder.origin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                            {selectedCustomFolder.origin} Unit
                          </Badge>
                        )}
                      </div>
                      <h2 className="mt-1 text-xl font-extrabold text-brand-950 sm:text-2xl">
                        {selectedCustomFolder.name}
                      </h2>
                    </div>
                  </div>

                  {selectedCustomFolder.description && (
                    <p className="mt-3 text-sm leading-relaxed text-ink-700">
                      {selectedCustomFolder.description}
                    </p>
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-ink-600">
                    {selectedCustomFolder.purpose && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-ink-800 ring-1 ring-ink-200">
                        <strong>Purpose:</strong> {selectedCustomFolder.purpose}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-ink-700 ring-1 ring-ink-200">
                      Created by: <strong className="text-ink-900">{selectedCustomFolder.createdByName} ({selectedCustomFolder.createdByRole})</strong>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-ink-700 ring-1 ring-ink-200">
                      Last updated: <strong className="text-ink-900">{formatDate(selectedCustomFolder.updatedAt)}</strong>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    icon={FilePlus2}
                    onClick={() => {
                      setAssignDocId('')
                      setIsAssignDocOpen(true)
                    }}
                  >
                    + File Document into Folder
                  </Button>
                  {canManageFolder(selectedCustomFolder) && (
                    <Button
                      variant="secondary"
                      icon={Edit3}
                      onClick={() => {
                        setEditFolderName(selectedCustomFolder.name)
                        setEditFolderCategory(selectedCustomFolder.category)
                        setEditFolderPurpose(selectedCustomFolder.purpose || '')
                        setEditFolderDescription(selectedCustomFolder.description || '')
                        setEditingFolder(selectedCustomFolder)
                      }}
                    >
                      Rename / Edit Folder
                    </Button>
                  )}
                  {canDeleteFolder(selectedCustomFolder) && (
                    <Button
                      variant="danger"
                      icon={Trash2}
                      onClick={() => setDeletingFolder(selectedCustomFolder)}
                    >
                      Delete Folder
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Card>

          {/* Submissions inside this Custom Folder */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-ink-900">
                  Documents Organized in this Folder
                </h3>
                <p className="text-xs text-ink-500">
                  Official active files and requests cataloged under {selectedCustomFolder.name}
                </p>
              </div>
              <span className="rounded-full bg-ink-100 px-3 py-1 text-xs font-semibold text-ink-700">
                {unitDocs.filter((d) => d.folderId === selectedCustomFolder.id).length} document(s)
              </span>
            </div>

            {(() => {
              const folderDocs = unitDocs.filter((d) => d.folderId === selectedCustomFolder.id)
              if (folderDocs.length === 0) {
                return (
                  <Card className="p-8">
                    <EmptyState
                      icon={FolderOpen}
                      title={`No documents filed in "${selectedCustomFolder.name}" yet`}
                      action={
                        <Button
                          onClick={() => {
                            setAssignDocId('')
                            setIsAssignDocOpen(true)
                          }}
                          icon={FilePlus2}
                        >
                          File a Document into this Folder
                        </Button>
                      }
                    >
                      Organize active paperwork or walk-in records into this folder by clicking the file button above.
                    </EmptyState>
                  </Card>
                )
              }

              return (
                <div className="grid gap-3 sm:grid-cols-1">
                  {folderDocs.map((doc) => {
                    const delayed = isDelayed(db, doc)
                    const req = userById(db, doc.requesterId)
                    const docType = db.documentTypes.find((t) => t.id === doc.typeId)
                    return (
                      <Card
                        key={doc.id}
                        className={cn(
                          'p-5 transition-all hover:border-brand-300 hover:shadow-xs',
                          doc.status === 'submitted' && 'border-warning-300 bg-warning-50/20',
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold text-ink-600">
                                {controlNumber(doc)}
                              </span>
                              <Badge tone="brand" dot={false}>
                                AY {docAcademicYear(doc)}
                              </Badge>
                              <Badge tone="neutral" dot={false}>
                                {revisionLabel(doc.revision)}
                              </Badge>
                              {docType && (
                                <Badge tone="brand" dot={false}>
                                  {docType.name}
                                </Badge>
                              )}
                              <span className="text-xs font-semibold text-ink-800">
                                {req?.name} ({req?.department})
                              </span>
                              <span className="text-xs text-ink-500">
                                · Submitted {formatDate(doc.submittedAt)}
                              </span>
                              {doc.encodedBySecretary && (
                                <Badge tone="brand" dot={false}>
                                  Walk-in Encoded
                                </Badge>
                              )}
                            </div>

                            <Link
                              to={`/app/documents/${doc.id}`}
                              className="mt-2 block text-lg font-bold text-ink-950 hover:text-brand-700 hover:underline"
                            >
                              {doc.title}
                            </Link>

                            {doc.description && (
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-600">
                                {doc.description}
                              </p>
                            )}

                            {doc.status === 'submitted' && (
                              <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-warning-50 px-2.5 py-1 text-xs font-semibold text-warning-800 ring-1 ring-inset ring-warning-200">
                                <AlertTriangle className="size-3.5 shrink-0 text-warning-700" />
                                <span>Needs content check and routing</span>
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center sm:flex-col sm:items-end gap-2 w-full sm:w-auto">
                            <StatusBadge doc={doc} audience="staff" db={db} />
                            {delayed && <DelayedBadge audience="staff" />}
                            <WaitingTime doc={doc} />

                            <div className="mt-2 flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => handleRemoveFromFolder(doc.id)}
                                className="text-xs font-medium text-ink-500 hover:text-danger-700 transition-colors"
                              >
                                Remove from folder
                              </button>
                              <Link
                                to={`/app/documents/${doc.id}`}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
                              >
                                Inspect & Route <ArrowRight className="size-3 shrink-0" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      </Card>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        </div>
      ) : selectedFolderType ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setSelectedFolderTypeId(null)}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:text-brand-900 transition-colors"
            >
              <ArrowLeft className="size-4" aria-hidden /> Back to all {unitTab} folders
            </button>
            <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
              <span
                className="cursor-pointer hover:underline"
                onClick={() => setSelectedFolderTypeId(null)}
              >
                {unitTab} Folders
              </span>
              <span>/</span>
              <span className="font-bold text-ink-900">{selectedFolderType.name}</span>
            </div>
          </div>

          {/* Folder Details Banner */}
          <Card className="overflow-hidden border-brand-200 bg-gradient-to-b from-brand-50/60 to-white">
            <div className="p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-11 items-center justify-center rounded-xl bg-brand-600 text-white shadow-xs">
                    <Folder className="size-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-2xs font-bold uppercase tracking-wider text-brand-700">
                        {unitTab} Records Folder
                      </span>
                      <Tooltip
                        content={
                          <div className="space-y-1.5 p-1 text-left text-xs max-w-xs">
                            <div className="font-bold text-white border-b border-white/20 pb-1">
                              {selectedFolderType.name} Details
                            </div>
                            <div>
                              <span className="font-semibold text-brand-200">Turnaround:</span>{' '}
                              <span>
                                {selectedFolderType.processingDays[0]}–{selectedFolderType.processingDays[1]} working days
                              </span>
                            </div>
                            <div>
                              <span className="font-semibold text-brand-200">Routing Workflow:</span>{' '}
                              <span>
                                Secretary →{' '}
                                {(unitTab === 'IDS'
                                  ? (selectedFolderType.idsRoute && selectedFolderType.idsRoute.length > 0
                                    ? selectedFolderType.idsRoute
                                    : ['chairperson', 'ids_principal', 'dean'])
                                  : (selectedFolderType.cessRoute && selectedFolderType.cessRoute.length > 0
                                    ? selectedFolderType.cessRoute
                                    : ['chairperson', 'dean'])
                                )
                                  .map((r) => OFFICE_LABEL[r as keyof typeof OFFICE_LABEL] || r)
                                  .join(' → ')}{' '}
                                → Release
                              </span>
                            </div>
                            <div>
                              <span className="font-semibold text-brand-200">Official Template:</span>{' '}
                              <span>{selectedFolderType.templateName || 'Blank Word template'}</span>
                            </div>
                          </div>
                        }
                        placement="bottom"
                      >
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-full bg-brand-100/90 px-2 py-0.5 text-2xs font-semibold text-brand-800 hover:bg-brand-200 transition-colors"
                        >
                          <Info className="size-3 text-brand-600" />
                          <span>Routing & Specs Info</span>
                        </button>
                      </Tooltip>
                    </div>
                    <h2 className="text-xl font-extrabold text-brand-950 sm:text-2xl">
                      {selectedFolderType.name}
                    </h2>
                  </div>
                </div>
              </div>

              {/* Short Description */}
              <p className="mt-3 text-sm leading-relaxed text-ink-700 max-w-3xl">
                {selectedFolderType.summary}
              </p>

              {/* Clear Division: Documents Inside vs Folder Setup */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-brand-100/70 pt-4">
                <Segmented<'submissions' | 'setup'>
                  label="Inside Folder View"
                  value={folderDetailTab}
                  onChange={setFolderDetailTab}
                  options={[
                    {
                      value: 'submissions',
                      label: 'Documents Inside',
                      count: unitDocs.filter((d) => d.typeId === selectedFolderType.id).length,
                    },
                    {
                      value: 'setup',
                      label: 'Folder Setup (Forms, Template & Routing)',
                      count: selectedFolderType.requirements.filter((r) => r.required).length,
                    },
                  ]}
                />
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge tone={selectedFolderType.audience === 'student' ? 'brand' : 'warning'} dot={false}>
                    {selectedFolderType.audience === 'student' ? 'Students Only' : 'Faculty Only'}
                  </Badge>
                  <Badge tone="neutral" dot={false}>
                    {isCustomDocumentType(selectedFolderType.id) ? 'Built-in Fallback' : 'Database Folder'}
                  </Badge>
                </div>
              </div>
            </div>
          </Card>

          {folderDetailTab === 'setup' ? (
            <Card className="p-5 sm:p-6 space-y-6">
              {/* Document Routing Sequence */}
              {(() => {
                const routeSteps =
                  (unitTab === 'IDS' ? selectedFolderType.idsRoute : selectedFolderType.cessRoute) ??
                  (unitTab === 'IDS' ? ['chairperson', 'ids_principal', 'dean'] : ['chairperson', 'dean'])
                return (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-ink-600">
                      Configured Document Routing Sequence
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-ink-200/80 bg-ink-50/70 p-3 text-xs font-semibold">
                      <span className="rounded-md bg-white px-2 py-1 text-ink-800 ring-1 ring-ink-200">
                        Secretary Check
                      </span>
                      {routeSteps.map((office, idx) => (
                        <span key={`${office}-${idx}`} className="inline-flex items-center gap-1.5">
                          <ArrowRight className="size-3.5 text-ink-400" aria-hidden />
                          <span className="rounded-md bg-brand-100/90 px-2 py-1 text-brand-950 ring-1 ring-brand-200">
                            {OFFICE_LABEL[office]}
                          </span>
                        </span>
                      ))}
                      <ArrowRight className="size-3.5 text-ink-400" aria-hidden />
                      <span className="rounded-md bg-emerald-100/80 px-2 py-1 text-emerald-900 ring-1 ring-emerald-200">
                        Release
                      </span>
                    </div>
                  </div>
                )
              })()}

              {/* Required Forms */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-ink-600">Required Forms</h3>
                {selectedFolderType.requirements.filter((item) => item.required).length > 0 ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {selectedFolderType.requirements.filter((item) => item.required).map((item, idx) => (
                      <div
                        key={item.id}
                        className="flex flex-col justify-between gap-2 rounded-xl border border-ink-200/80 bg-white p-3.5 shadow-2xs"
                      >
                        <div className="space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-ink-950">
                              {idx + 1}. {item.label}
                            </p>
                            <Badge tone="brand" dot={false}>Required</Badge>
                          </div>
                          {item.source && (
                            <p className="flex items-start gap-1.5 text-xs text-ink-600">
                              <MapPin className="mt-0.5 size-3.5 shrink-0 text-brand-700" aria-hidden />
                              <span>
                                <strong className="font-semibold text-ink-800">Where to get it:</strong> {item.source}
                              </span>
                            </p>
                          )}
                        </div>
                        <div className="pt-1">
                          {item.formUrl ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              icon={Download}
                              onClick={() =>
                                downloadStoredFile(item.formUrl, item.formName || item.label).catch(() =>
                                  toast.error('Form download failed', 'Could not download the attached form file.'),
                                )
                              }
                            >
                              {item.formName || `Download ${item.label}`}
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs text-ink-500">
                              <FileText className="size-3.5 text-ink-400" aria-hidden />
                              No file attached
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-ink-600">No required forms configured.</p>
                )}
              </div>

              {/* Official Template Actions */}
              <div className="flex flex-wrap items-center gap-2.5 border-t border-ink-100 pt-4">
                {selectedFolderType.templateUrl ? (
                  <Button
                    variant="secondary"
                    icon={Download}
                    onClick={() =>
                      downloadStoredFile(
                        selectedFolderType.templateUrl,
                        selectedFolderType.templateName || `${selectedFolderType.name}.docx`,
                      ).catch(() => toast.error('Template download failed'))
                    }
                  >
                    Download Template{selectedFolderType.templateName ? ` (${selectedFolderType.templateName})` : ''}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    icon={Download}
                    onClick={() =>
                      downloadFolderForm(selectedFolderType, unitTab).catch(() =>
                        toast.error('Template download failed'),
                      )
                    }
                  >
                    Download Blank Template (.docx)
                  </Button>
                )}
                <Button
                  variant="secondary"
                  icon={UploadCloud}
                  onClick={() => templateInputRef.current?.click()}
                >
                  Upload / Replace Template
                </Button>
                <input
                  type="file"
                  ref={templateInputRef}
                  className="hidden"
                  accept=".pdf,.doc,.docx"
                  onChange={(e) => handleUploadTemplate(e, selectedFolderType)}
                />
              </div>
            </Card>
          ) : (
            /* Submissions inside this Folder */
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <Tooltip content="List of active submissions filed under this specific document category and academic unit" placement="top">
                    <h3 className="inline-block cursor-help text-base font-bold text-ink-900 transition-colors hover:text-brand-700">
                      {unitTab} Submissions Inside This Folder
                    </h3>
                  </Tooltip>
                  <p className="text-xs text-ink-500">
                    Active requests filed under {selectedFolderType.name} ({unitTab})
                  </p>
                </div>
                <span className="rounded-full bg-ink-100 px-3 py-1 text-xs font-semibold text-ink-700">
                  {unitDocs.filter((d) => d.typeId === selectedFolderType.id).length} record(s)
                </span>
              </div>

              {(() => {
                const typeDocs = unitDocs.filter((d) => d.typeId === selectedFolderType.id)
                if (typeDocs.length === 0) {
                  return (
                    <Card className="p-8">
                    <EmptyState
                      icon={FolderOpen}
                      title={`No active ${selectedFolderType.name} records for ${unitTab}`}
                    >
                      There are currently no active document requests under this category in the {unitTab} registry.
                    </EmptyState>
                  </Card>
                )
              }

              return (
                <div className="grid gap-3 sm:grid-cols-1">
                  {typeDocs.map((doc) => {
                    const delayed = isDelayed(db, doc)
                    const req = userById(db, doc.requesterId)
                    return (
                      <Card
                        key={doc.id}
                        className={cn(
                          'p-5 transition-all hover:border-brand-300 hover:shadow-xs',
                          doc.status === 'submitted' && 'border-warning-300 bg-warning-50/20',
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold text-ink-600">
                                {controlNumber(doc)}
                              </span>
                              <Badge tone="brand" dot={false}>
                                AY {docAcademicYear(doc)}
                              </Badge>
                              <Badge tone="neutral" dot={false}>
                                {revisionLabel(doc.revision)}
                              </Badge>
                              <span className="text-xs font-semibold text-ink-800">
                                {req?.name} ({req?.department})
                              </span>
                              <span className="text-xs text-ink-500">
                                · Submitted {formatDate(doc.submittedAt)}
                              </span>
                              {doc.encodedBySecretary && (
                                <Badge tone="brand" dot={false}>
                                  Walk-in Encoded
                                </Badge>
                              )}
                            </div>

                            <Link
                              to={`/app/documents/${doc.id}`}
                              className="mt-2 block text-lg font-bold text-ink-950 hover:text-brand-700 hover:underline"
                            >
                              {doc.title}
                            </Link>

                            {doc.description && (
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-600">
                                {doc.description}
                              </p>
                            )}

                            {doc.status === 'submitted' && (
                              <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-warning-50 px-2.5 py-1 text-xs font-semibold text-warning-800 ring-1 ring-inset ring-warning-200">
                                <AlertTriangle className="size-3.5 shrink-0 text-warning-700" />
                                <span>Needs content check and routing</span>
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center sm:flex-col sm:items-end gap-2 w-full sm:w-auto">
                            <StatusBadge doc={doc} audience="staff" db={db} />
                            {delayed && <DelayedBadge audience="staff" />}
                            <WaitingTime doc={doc} />

                            <Link
                              to={`/app/documents/${doc.id}`}
                              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
                            >
                              Inspect & Route <ArrowRight className="size-3 shrink-0" />
                            </Link>
                          </div>
                        </div>
                      </Card>
                    )
                  })}
                </div>
              )
            })()}
          </div>
          )}
        </div>
      ) : (
        /* ------------------------------------------------------------------ */
        /* CASE B: Main Unit Repository (Folders vs Table View)               */
        /* ------------------------------------------------------------------ */
        <div className="space-y-6">
          {/* VIEW 1: CATEGORY FOLDERS vs CUSTOM FOLDERS */}
          {viewMode === 'folders' && (
            <div className="space-y-4">
              {/* Secondary Sub-Navigation for Folders: Student vs Faculty Folders (Requested by College Secretary) */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-3">
                <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-ink-100/70 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setFolderSubTab('categories')
                      setFolderAudienceTab('all')
                    }}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-bold transition-all',
                      folderSubTab === 'categories' && folderAudienceTab === 'all'
                        ? 'bg-white text-brand-950 shadow-2xs ring-1 ring-ink-200/50'
                        : 'text-ink-600 hover:text-ink-950',
                    )}
                  >
                    <Folder className="size-3.5" />
                    <span>All Folders ({unitTypes.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFolderSubTab('categories')
                      setFolderAudienceTab('student')
                    }}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-bold transition-all',
                      folderSubTab === 'categories' && folderAudienceTab === 'student'
                        ? 'bg-white text-brand-950 shadow-2xs ring-1 ring-ink-200/50'
                        : 'text-ink-600 hover:text-ink-950',
                    )}
                  >
                    <GraduationCap className="size-3.5" />
                    <span>Student Documents ({studentTypes.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFolderSubTab('categories')
                      setFolderAudienceTab('faculty')
                    }}
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-bold transition-all',
                      folderSubTab === 'categories' && folderAudienceTab === 'faculty'
                        ? 'bg-white text-brand-950 shadow-2xs ring-1 ring-ink-200/50'
                        : 'text-ink-600 hover:text-ink-950',
                    )}
                  >
                    <Users className="size-3.5" />
                    <span>Faculty Documents ({facultyTypes.length})</span>
                  </button>
                  {customFolders.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFolderSubTab('custom')}
                      className={cn(
                        'flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-bold transition-all',
                        folderSubTab === 'custom'
                          ? 'bg-white text-brand-950 shadow-2xs ring-1 ring-ink-200/50'
                          : 'text-ink-600 hover:text-ink-950',
                      )}
                    >
                      <FolderOpen className="size-3.5" />
                      <span>Custom Repositories ({customFolders.length})</span>
                    </button>
                  )}
                </div>

                {user.role !== 'student' && (
                  <Button
                    size="sm"
                    variant={isFolderSelectMode ? 'secondary' : 'primary'}
                    icon={isFolderSelectMode ? X : CheckSquare}
                    onClick={() => {
                      if (isFolderSelectMode) {
                        setIsFolderSelectMode(false)
                        setSelectedFolderIds([])
                      } else {
                        setIsFolderSelectMode(true)
                        setSelectedFolderIds([])
                      }
                    }}
                  >
                    {isFolderSelectMode ? 'Cancel Selection' : 'Select Folders'}
                  </Button>
                )}
              </div>

              {isFolderSelectMode && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50/70 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={toggleSelectAllFolders}
                      className="inline-flex items-center gap-2 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-brand-800 shadow-2xs ring-1 ring-brand-200 hover:bg-brand-50"
                    >
                      {allVisibleFoldersSelected ? (
                        <CheckSquare className="size-4 text-brand-700" />
                      ) : (
                        <Square className="size-4 text-ink-400" />
                      )}
                      <span>{allVisibleFoldersSelected ? 'Deselect All' : `Select All (${activeFolderIds.length})`}</span>
                    </button>
                    <span className="text-xs font-semibold text-brand-900">
                      {selectedFolderIds.length} {selectedFolderIds.length === 1 ? 'folder' : 'folders'} selected
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Archive}
                      disabled={selectedFolderIds.length === 0}
                      onClick={() => setConfirmFolderAction('archive')}
                    >
                      Archive Selected ({selectedFolderIds.length})
                    </Button>
                    <Button
                      size="sm"
                      variant="danger-soft"
                      icon={Trash2}
                      disabled={selectedFolderIds.length === 0}
                      onClick={() => setConfirmFolderAction('remove')}
                    >
                      Remove Selected ({selectedFolderIds.length})
                    </Button>
                  </div>
                </div>
              )}

              {folderSubTab === 'categories' ? (
                displayedTypes.length === 0 ? (
                  <Card className="p-8">
                    <EmptyState
                      icon={FolderOpen}
                      title={`No ${folderAudienceTab === 'student' ? 'Student' : folderAudienceTab === 'faculty' ? 'Faculty' : ''} document folders found in ${unitTab}`}
                      action={
                        user.role !== 'student' ? (
                          <Button
                            icon={FolderPlus}
                            onClick={() => setIsCreateDocFolderOpen(true)}
                          >
                            Create New Folder
                          </Button>
                        ) : undefined
                      }
                    >
                      Establish official document category folders and checklists for {folderAudienceTab === 'student' ? 'students' : 'faculty'} in {unitTab}.
                    </EmptyState>
                  </Card>
                ) : (
                  (() => {
                    const dbFolders = displayedTypes.filter((t) => !isCustomDocumentType(t.id))
                    const fallbackFolders = displayedTypes.filter((t) => isCustomDocumentType(t.id))

                    const renderFolderCard = (t: DocumentType, isFallback: boolean) => {
                      const typeDocs = unitDocs.filter((d) => d.typeId === t.id)
                      const toCheckCount = typeDocs.filter((d) => d.status === 'submitted').length
                      const inReviewCount = typeDocs.filter((d) => d.status === 'with_office').length
                      const readyCount = typeDocs.filter((d) => d.status === 'ready').length
                      const returnedCount = typeDocs.filter((d) => d.status === 'returned').length
                      const rejectedCount = typeDocs.filter((d) => d.status === 'rejected').length
                      const isSelected = selectedFolderIds.includes(t.id)
                      const reqCount = t.requirements.filter((r) => r.required).length
                      const routeSteps =
                        (unitTab === 'IDS' ? t.idsRoute : t.cessRoute) ??
                        (unitTab === 'IDS' ? ['chairperson', 'ids_principal', 'dean'] : ['chairperson', 'dean'])

                      return (
                        <Card
                          key={t.id}
                          onClick={isFolderSelectMode && !isFallback ? () => toggleFolderSelection(t.id) : undefined}
                          className={cn(
                            'group flex flex-col justify-between overflow-hidden transition-all duration-200',
                            isFolderSelectMode && !isFallback && 'cursor-pointer',
                            isSelected
                              ? 'border-brand-600 bg-brand-50/30 ring-2 ring-brand-600 shadow-md'
                              : isFallback
                              ? 'border-dashed border-ink-300 bg-ink-50/30 hover:border-brand-400 hover:bg-white hover:shadow-sm'
                              : 'border-ink-200 hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-md',
                          )}
                        >
                          <div className="p-5 sm:p-6">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3">
                                {isFolderSelectMode && !isFallback && (
                                  <span className="shrink-0 text-brand-700">
                                    {isSelected ? (
                                      <CheckSquare className="size-5 text-brand-700" />
                                    ) : (
                                      <Square className="size-5 text-ink-400" />
                                    )}
                                  </span>
                                )}
                                <div
                                  onClick={(e) => {
                                    if (isFolderSelectMode) return
                                    e.stopPropagation()
                                    setFolderDetailTab('submissions')
                                    setSelectedFolderTypeId(t.id)
                                  }}
                                  className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-200/60 transition-transform group-hover:scale-105 group-hover:bg-brand-600 group-hover:text-white"
                                >
                                  <Folder className="size-6" />
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <Badge tone={t.audience === 'student' ? 'brand' : 'warning'} dot={false}>
                                  {t.audience === 'student' ? 'Students Only' : 'Faculty Only'}
                                </Badge>
                                {toCheckCount > 0 && (
                                  <Badge tone="warning" dot={false}>
                                    {toCheckCount} To Check
                                  </Badge>
                                )}
                                {inReviewCount > 0 && (
                                  <Badge tone="brand" dot={false}>
                                    {inReviewCount} In Review
                                  </Badge>
                                )}
                                {readyCount > 0 && (
                                  <Badge tone="success" dot={false}>
                                    {readyCount} Ready
                                  </Badge>
                                )}
                                {returnedCount > 0 && (
                                  <Badge tone="warning" dot={false}>
                                    {returnedCount} Returned
                                  </Badge>
                                )}
                                {rejectedCount > 0 && (
                                  <Badge tone="danger" dot={false}>
                                    {rejectedCount} Rejected
                                  </Badge>
                                )}
                                <span className="rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-semibold text-ink-700">
                                  {typeDocs.length === 1 ? '1 document' : `${typeDocs.length} documents`}
                                </span>
                              </div>
                            </div>

                            <div className="mt-4">
                              <h3
                                onClick={() => {
                                  setFolderDetailTab('submissions')
                                  setSelectedFolderTypeId(t.id)
                                }}
                                className="cursor-pointer text-base font-bold text-ink-950 transition-colors group-hover:text-brand-800"
                              >
                                {t.name}
                              </h3>
                              <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-ink-600">
                                {t.summary}
                              </p>
                            </div>

                            {/* Inside-folder contents preview */}
                            {!isFallback && (
                              <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-t border-ink-100 pt-3 text-[11px] text-ink-600">
                                <span className="rounded bg-ink-100/80 px-2 py-0.5 font-semibold text-ink-700">
                                  {reqCount} {reqCount === 1 ? 'required form' : 'required forms'}
                                </span>
                                <span className="rounded bg-ink-100/80 px-2 py-0.5 font-semibold text-ink-700">
                                  {t.templateUrl ? 'Template attached' : 'Blank template'}
                                </span>
                                <span className="rounded bg-brand-50 px-2 py-0.5 font-semibold text-brand-800">
                                  Route: {routeSteps.map((o) => SHORT_OFFICE_LABEL[o]).join(' → ')}
                                </span>
                              </div>
                            )}
                          </div>

                          {/* Folder Card Actions */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 bg-ink-50/50 px-5 py-3">
                            <button
                              type="button"
                              onClick={() => {
                                setFolderDetailTab('submissions')
                                setSelectedFolderTypeId(t.id)
                              }}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-900"
                            >
                              View Documents ({typeDocs.length}) <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                            </button>
                            {!isFallback && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFolderDetailTab('setup')
                                  setSelectedFolderTypeId(t.id)
                                }}
                                className="text-xs font-semibold text-ink-600 hover:text-brand-800 hover:underline"
                              >
                                Forms &amp; Routing
                              </button>
                            )}
                          </div>
                        </Card>
                      )
                    }

                    return (
                      <div className="space-y-6">
                        {/* Section 1: Database Document Type Folders */}
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h3 className="text-sm font-bold text-ink-900">
                                {unitTab} Document Type Folders ({dbFolders.length})
                              </h3>
                              <p className="text-xs text-ink-500">
                                Synced with database (<code className="font-mono text-[11px]">document_type</code>) — each folder holds its own checklist, template, routing sequence, and submitted documents.
                              </p>
                            </div>
                          </div>

                          {dbFolders.length === 0 ? (
                            <Card className="p-6 text-center">
                              <p className="text-sm font-semibold text-ink-700">
                                No database folders yet for {folderAudienceTab === 'student' ? 'Students' : folderAudienceTab === 'faculty' ? 'Faculty' : 'this unit'} in {unitTab}.
                              </p>
                              <p className="mt-1 text-xs text-ink-500">
                                Click <strong>Create Folder</strong> above to add a new document type folder.
                              </p>
                            </Card>
                          ) : (
                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-2">
                              {dbFolders.map((t) => renderFolderCard(t, false))}
                            </div>
                          )}
                        </div>

                        {/* Section 2: Built-in System "Others" Fallback */}
                        {fallbackFolders.length > 0 && (
                          <div className="space-y-3 border-t border-ink-200/80 pt-5">
                            <div>
                              <h3 className="text-xs font-bold uppercase tracking-wider text-ink-500">
                                Built-in System Fallback ({fallbackFolders.length})
                              </h3>
                              <p className="text-xs text-ink-500">
                                Always available for unlisted custom requests (not stored as a deletable row in <code className="font-mono text-[11px]">document_type</code>).
                              </p>
                            </div>
                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-2">
                              {fallbackFolders.map((t) => renderFolderCard(t, true))}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })()
                )
              ) : (
                /* CUSTOM FOLDERS GRID (PB-58) */
                <div className="space-y-4">
                  {customFolders.length === 0 ? (
                    <Card className="p-8">
                      <EmptyState
                        icon={FolderOpen}
                        title="No custom repository folders yet"
                        action={
                          user.role !== 'student' ? (
                            <Button
                              icon={FolderPlus}
                              onClick={() => {
                                setNewFolderName('')
                                setNewFolderCategory('academic')
                                setNewFolderPurpose('')
                                setNewFolderDescription('')
                                setIsCreateFolderOpen(true)
                              }}
                            >
                              + Create First Repository Folder
                            </Button>
                          ) : undefined
                        }
                      >
                        Create custom folders to organize institutional documents by purpose, accreditation criteria, committee reviews, or specialized departments.
                      </EmptyState>
                    </Card>
                  ) : (
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-2">
                      {customFolders.map((f) => {
                        const folderDocs = unitDocs.filter((d) => d.folderId === f.id)
                        const catInfo = FOLDER_CATEGORY_LABELS[f.category] || { label: f.category, tone: 'brand' as const }
                        const isSelected = selectedFolderIds.includes(f.id)
                        return (
                          <Card
                            key={f.id}
                            onClick={isFolderSelectMode ? () => toggleFolderSelection(f.id) : undefined}
                            className={cn(
                              'group flex flex-col justify-between overflow-hidden transition-all duration-200',
                              isFolderSelectMode && 'cursor-pointer',
                              isSelected
                                ? 'border-brand-600 bg-brand-50/30 ring-2 ring-brand-600 shadow-md'
                                : 'border-ink-200 hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-md',
                            )}
                          >
                            <div className="p-5 sm:p-6">
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-center gap-3">
                                  {isFolderSelectMode && (
                                    <span className="shrink-0 text-brand-700">
                                      {isSelected ? (
                                        <CheckSquare className="size-5 text-brand-700" />
                                      ) : (
                                        <Square className="size-5 text-ink-400" />
                                      )}
                                    </span>
                                  )}
                                  <div
                                    onClick={(e) => {
                                      if (isFolderSelectMode) return
                                      e.stopPropagation()
                                      setSelectedCustomFolderId(f.id)
                                    }}
                                    className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-200/60 transition-transform group-hover:scale-105 group-hover:bg-brand-600 group-hover:text-white"
                                  >
                                    <FolderOpen className="size-6" />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <Badge tone={catInfo.tone} dot={false} className="capitalize text-3xs">
                                    {catInfo.label}
                                  </Badge>
                                  {f.isSystem && (
                                    <Badge tone="neutral" dot={false} className="text-3xs">
                                      System
                                    </Badge>
                                  )}
                                  <span className="rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-semibold text-ink-700">
                                    {folderDocs.length === 1 ? '1 document' : `${folderDocs.length} documents`}
                                  </span>
                                </div>
                              </div>

                              <div className="mt-4">
                                <h3
                                  onClick={() => setSelectedCustomFolderId(f.id)}
                                  className="cursor-pointer text-base font-bold text-ink-950 transition-colors group-hover:text-brand-800"
                                >
                                  {f.name}
                                </h3>
                                {f.description && (
                                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-600">
                                    {f.description}
                                  </p>
                                )}
                              </div>

                              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3 text-2xs text-ink-500">
                                <span>
                                  Created by <strong>{f.createdByName}</strong> ({f.createdByRole})
                                </span>
                                <span>{formatDate(f.updatedAt)}</span>
                              </div>
                            </div>

                            {/* Folder Card Actions */}
                            <div className="flex items-center justify-between border-t border-ink-100 bg-ink-50/50 px-5 py-3">
                              <button
                                type="button"
                                onClick={() => setSelectedCustomFolderId(f.id)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-900"
                              >
                                Open Folder <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                              </button>

                              <div className="flex items-center gap-2">
                                {canManageFolder(f) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditFolderName(f.name)
                                      setEditFolderCategory(f.category)
                                      setEditFolderPurpose(f.purpose || '')
                                      setEditFolderDescription(f.description || '')
                                      setEditingFolder(f)
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 shadow-2xs ring-1 ring-ink-200 hover:bg-ink-50"
                                  >
                                    <Edit3 className="size-3" /> Edit
                                  </button>
                                )}
                                {canDeleteFolder(f) && (
                                  <button
                                    type="button"
                                    onClick={() => setDeletingFolder(f)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-danger-700 shadow-2xs ring-1 ring-danger-200 hover:bg-danger-50"
                                  >
                                    <Trash2 className="size-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </Card>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* VIEW 2: FLAT TABLE SEARCH & EXPORT */}
          {viewMode === 'table' && (
            <Card>
              <div className="border-b border-ink-100 bg-ink-50/50 p-3.5">
                <Segmented<string>
                  label="Quick Status Queue"
                  value={filters.status || 'all'}
                  onChange={(val) => {
                    setFilters({ ...filters, status: val === 'all' ? '' : (val as Filters['status']) })
                  }}
                  options={[
                    { value: 'all', label: 'All Records', count: unitDocs.length },
                    {
                      value: 'submitted',
                      label: 'Verify Content',
                      count: unitDocs.filter((d) => d.status === 'submitted').length,
                    },
                    {
                      value: 'with_office',
                      label: 'In Review',
                      count: unitDocs.filter((d) => d.status === 'with_office').length,
                    },
                    {
                      value: 'ready',
                      label: 'Ready for Release',
                      count: unitDocs.filter((d) => d.status === 'ready').length,
                    },
                    {
                      value: 'returned',
                      label: 'Returned for Revision',
                      count: unitDocs.filter((d) => d.status === 'returned').length,
                    },
                    {
                      value: 'rejected',
                      label: 'Disapproved / Rejected',
                      count: unitDocs.filter((d) => d.status === 'rejected').length,
                    },
                  ]}
                />
              </div>

              <FilterBar
                db={db}
                documentTypes={unitTypes}
                filters={filters}
                setFilters={setFilters}
                showOffice
                audience="all"
                searchLabel={`Search ${unitTab} records by title, control number, or requester…`}
              />

              <DocumentList
                db={db}
                docs={result}
                audience="staff"
                showRequester
                showWaiting
                filteredEmpty={active ? { onClear: clear } : null}
                empty={
                  <EmptyState
                    icon={Files}
                    title={`No active ${unitTab} documents in the repository`}
                  >
                    Document requests submitted for {unitTab} will appear here.
                  </EmptyState>
                }
              />
            </Card>
          )}
        </div>
      )}

      {/* PB-58: Create Custom Repository Folder Dialog */}
      <Dialog
        open={isCreateFolderOpen}
        onClose={() => setIsCreateFolderOpen(false)}
        title="Create Repository Folder"
        description="Establish a dedicated custom folder in the document repository to organize files by category, purpose, or institutional accreditation requirements."
        busy={createFolderBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setIsCreateFolderOpen(false)}
              disabled={createFolderBusy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleCreateFolder}
              loading={createFolderBusy}
              icon={FolderPlus}
            >
              Create Folder
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateFolder} className="space-y-4">
          <Field label="Folder Name" required>
            <Input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="e.g. AY 2026-2027 Accreditation Portfolios"
              required
            />
          </Field>

          <Field label="Folder Category" required>
            <Select
              value={newFolderCategory}
              onChange={(e) => setNewFolderCategory(e.target.value as FolderCategory)}
            >
              <option value="academic">Academic Curriculum</option>
              <option value="administrative">Administrative & HR</option>
              <option value="accreditation">Accreditation Quality</option>
              <option value="financial">Financial & Grants</option>
              <option value="general">General Repository</option>
            </Select>
          </Field>

          <Field label="Specific Purpose" optional hint="Specific committee, audit, or departmental purpose">
            <Input
              value={newFolderPurpose}
              onChange={(e) => setNewFolderPurpose(e.target.value)}
              placeholder="e.g. Institutional accreditation compliance and evaluation"
            />
          </Field>

          <Field label="Detailed Description" optional>
            <Textarea
              rows={3}
              value={newFolderDescription}
              onChange={(e) => setNewFolderDescription(e.target.value)}
              placeholder="Provide context regarding documents stored in this folder..."
            />
          </Field>
        </form>
      </Dialog>

      {/* PB-58: Rename / Edit Folder Dialog */}
      <Dialog
        open={editingFolder !== null}
        onClose={() => setEditingFolder(null)}
        title={`Rename / Edit Folder — ${editingFolder?.name}`}
        description="Modify folder metadata, category classification, or operational purpose."
        busy={editFolderBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setEditingFolder(null)}
              disabled={editFolderBusy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleEditFolder}
              loading={editFolderBusy}
              icon={Edit3}
            >
              Save Changes
            </Button>
          </>
        }
      >
        <form onSubmit={handleEditFolder} className="space-y-4">
          <Field label="Folder Name" required>
            <Input
              value={editFolderName}
              onChange={(e) => setEditFolderName(e.target.value)}
              required
            />
          </Field>

          <Field label="Folder Category" required>
            <Select
              value={editFolderCategory}
              onChange={(e) => setEditFolderCategory(e.target.value as FolderCategory)}
            >
              <option value="academic">Academic Curriculum</option>
              <option value="administrative">Administrative & HR</option>
              <option value="accreditation">Accreditation Quality</option>
              <option value="financial">Financial & Grants</option>
              <option value="general">General Repository</option>
            </Select>
          </Field>

          <Field label="Specific Purpose" optional>
            <Input
              value={editFolderPurpose}
              onChange={(e) => setEditFolderPurpose(e.target.value)}
            />
          </Field>

          <Field label="Detailed Description" optional>
            <Textarea
              rows={3}
              value={editFolderDescription}
              onChange={(e) => setEditFolderDescription(e.target.value)}
            />
          </Field>
        </form>
      </Dialog>

      {/* PB-58: Delete Folder Confirmation Dialog */}
      <Dialog
        open={deletingFolder !== null}
        onClose={() => setDeletingFolder(null)}
        title="Delete Repository Folder"
        description={`Are you sure you want to delete the folder "${deletingFolder?.name}"? Documents currently inside this folder will not be deleted; they will be safely unfiled back to the root repository.`}
        busy={deleteFolderBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDeletingFolder(null)}
              disabled={deleteFolderBusy}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDeleteFolder}
              loading={deleteFolderBusy}
              icon={Trash2}
            >
              Delete Folder
            </Button>
          </>
        }
      >
        <div className="rounded-xl border border-danger-200 bg-danger-50/70 p-4 text-xs text-danger-900">
          <p className="font-bold">Permanent Folder Removal</p>
          <p className="mt-1">
            This action cannot be undone. System category folders are protected and cannot be deleted.
          </p>
        </div>
      </Dialog>

      {isCreateDocFolderOpen && <CreateDocumentFolderDialog
        defaultUnit={unitTab}
        defaultAudience={folderAudienceTab === 'student' || folderAudienceTab === 'faculty' ? folderAudienceTab : undefined}
        onClose={() => setIsCreateDocFolderOpen(false)}
        onCreated={(type, unit) => {
          setUnitTab(unit)
          setViewMode('folders')
          setFolderSubTab('categories')
          setFolderAudienceTab(type.audience)
          setSelectedCustomFolderId(null)
          setSelectedFolderTypeId(type.id)
          setIsCreateDocFolderOpen(false)
        }} />}

      {/* PB-58: File / Assign Document to Folder Dialog */}
      <Dialog
        open={isAssignDocOpen}
        onClose={() => setIsAssignDocOpen(false)}
        title={`File Document into "${selectedCustomFolder?.name}"`}
        description="Select an active document request from the repository to organize into this folder."
        busy={assignDocBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setIsAssignDocOpen(false)}
              disabled={assignDocBusy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleAssignDocToFolder}
              loading={assignDocBusy}
              icon={FilePlus2}
              disabled={!assignDocId}
            >
              Assign to Folder
            </Button>
          </>
        }
      >
        <form onSubmit={handleAssignDocToFolder} className="space-y-4">
          <Field label="Select Document to File" required hint="Choose an active document currently not in this folder">
            <Select
              value={assignDocId}
              onChange={(e) => setAssignDocId(e.target.value)}
              required
            >
              <option value="">-- Choose a document from the registry --</option>
              {unitDocs
                .filter((d) => d.folderId !== selectedCustomFolder?.id)
                .map((d) => {
                  const req = userById(db, d.requesterId)
                  return (
                    <option key={d.id} value={d.id}>
                      {controlNumber(d)} — {d.title} ({req?.name ?? 'Requester'})
                    </option>
                  )
                })}
            </Select>
          </Field>
        </form>
      </Dialog>

      {/* Confirm Archive or Remove Selected Folders Dialog */}
      <Dialog
        open={!!confirmFolderAction}
        onClose={() => {
          if (!folderActionBusy) {
            setConfirmFolderAction(null)
            setArchiveFiscalYearMode('auto')
          }
        }}
        size="sm"
        title={
          confirmFolderAction === 'archive'
            ? 'Archive Selected Folders?'
            : 'Remove Selected Folders?'
        }
        description={
          confirmFolderAction === 'archive'
            ? `Move all active documents in the ${selectedFolderIds.length} selected folder(s) into the College Document Archive?`
            : `Permanently remove the ${selectedFolderIds.length} selected folder(s) from the active folders list?`
        }
        busy={folderActionBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setConfirmFolderAction(null)
                setArchiveFiscalYearMode('auto')
              }}
              disabled={folderActionBusy}
            >
              Cancel
            </Button>
            <Button
              variant={confirmFolderAction === 'remove' ? 'danger' : 'primary'}
              onClick={handleConfirmFolderAction}
              loading={folderActionBusy}
              icon={confirmFolderAction === 'archive' ? Archive : Trash2}
            >
              {confirmFolderAction === 'archive' ? 'Archive Selected' : 'Remove Selected'}
            </Button>
          </>
        }
      >
        {confirmFolderAction === 'archive' ? (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-ink-600">
              All active documents inside the selected folder(s) will be marked as archived and filed into the College Document Archive under their proper fiscal year.
            </p>
            {activeDocsInSelectedFolders.length === 0 ? (
              <div className="rounded-xl bg-ink-50 p-3 text-xs text-ink-600 ring-1 ring-inset ring-ink-200">
                No active documents found in the selected folder(s). Current fiscal year: <strong className="text-ink-900">AY {currentFY}</strong>.
              </div>
            ) : mismatchedYearDocs.length === 0 ? (
              <div className="rounded-xl bg-brand-50/70 p-3 text-xs text-brand-900 ring-1 ring-inset ring-brand-200">
                All <strong>{activeDocsInSelectedFolders.length}</strong> active document(s) match the current date&apos;s fiscal year (<strong>AY {currentFY}</strong>) and will be archived under <strong>AY {currentFY}</strong>.
              </div>
            ) : (
              <div className="space-y-2.5 rounded-xl bg-amber-50/80 p-3 text-xs text-amber-950 ring-1 ring-inset ring-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
                  <div>
                    <p className="font-semibold">
                      {mismatchedYearDocs.length} of {activeDocsInSelectedFolders.length} document(s) do not match the current fiscal year (AY {currentFY})
                    </p>
                    <p className="mt-0.5 text-amber-800">
                      Detected fiscal year(s): {detectedArchiveYears.map((y) => `AY ${y}`).join(', ')}.
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5 pt-1">
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white/80 px-2.5 py-2 ring-1 ring-amber-200/80">
                    <input
                      type="radio"
                      name="archive-fy-mode"
                      checked={archiveFiscalYearMode === 'auto'}
                      onChange={() => setArchiveFiscalYearMode('auto')}
                      className="accent-brand-700"
                    />
                    <span>
                      Archive under each document&apos;s proper fiscal year ({detectedArchiveYears.map((y) => `AY ${y}`).join(', ')})
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-white/80 px-2.5 py-2 ring-1 ring-amber-200/80">
                    <input
                      type="radio"
                      name="archive-fy-mode"
                      checked={archiveFiscalYearMode === 'current'}
                      onChange={() => setArchiveFiscalYearMode('current')}
                      className="accent-brand-700"
                    />
                    <span>File all under current fiscal year (AY {currentFY})</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs leading-relaxed text-ink-600">
            Selected folders will be removed from the repository. System-protected folders (such as &quot;Others&quot;) will remain intact.
          </p>
        )}
      </Dialog>
    </div>
  )
}
