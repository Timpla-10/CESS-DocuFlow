import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Building2,
  Check,
  CheckCircle2,
  FileText,
  FolderPlus,
  GitBranch,
  GraduationCap,
  MapPin,
  Paperclip,
  Plus,
  RefreshCw,
  School,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react'
import { useMemo, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Badge, Button, Tooltip, cn } from '../../components/ui'
import { OFFICE_LABEL, SHORT_OFFICE_LABEL } from '../../content/language'
import { MAX_FILE_MB } from '../../data/engine'
import {
  MOO_DOCUMENT_SERVICES,
  type MooDocumentService,
  type MooFormRule,
} from '../../data/mooRequiredFormsCatalog'
import { api } from '../../data/store'
import type { DocumentType, OfficeId, Origin } from '../../data/types'
import {
  classifyRequiredFormFile,
  matchMooDocumentService,
} from '../../lib/requiredFormExpertSystem'
import { uploadDocumentTypeFile } from '../../lib/storedFiles'
import { MooRequiredFormsReferenceDialog } from './MooRequiredFormsReferenceDialog'

const ROUTABLE_OFFICES: OfficeId[] = ['dean', 'chairperson', 'ids_principal', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor']
const FULL_UNIVERSITY_ROUTE: OfficeId[] = ['dean', 'chairperson', 'vcaf', 'ovcsas', 'chancellor']
const UPLOAD_CONCURRENCY = 4
const INITIAL_VISIBLE_ROWS = 50

type FormDraftOrigin = 'expert-matched' | 'expert-fallback' | 'moo-checklist' | 'manual'
type FormFilterTab = 'all' | 'matched' | 'review' | 'duplicates'

interface RequiredFormDraft {
  id: string
  name: string
  file?: File
  whereToGet: string
  origin: FormDraftOrigin
  inferenceReason?: string
  matchedRuleId?: string
  /** Protects manual edits when re-scanning against a newly matched MOO document. */
  nameEdited?: boolean
}

interface BulkScanSummary {
  total: number
  matched: number
  merged: number
  review: number
  skipped: string[]
}

const createManualForm = (): RequiredFormDraft => ({
  id: crypto.randomUUID(),
  name: '',
  whereToGet: '',
  origin: 'manual',
})

const TEMPLATE_EXT_RE = /\.(pdf|docx?)$/i
const REQUIREMENT_EXT_RE = /\.(pdf|docx?)$/i

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function CreateDocumentFolderDialog({
  onClose,
  onCreated,
  defaultUnit,
  defaultAudience,
}: {
  onClose: () => void
  onCreated: (type: DocumentType, unit: Origin) => void
  defaultUnit?: Origin
  defaultAudience?: DocumentType['audience']
}) {
  const user = useUser()
  const toast = useToast()

  // 1. Document Title
  const [title, setTitle] = useState('')
  // 2. Document Unit (CESS / IDS)
  const [unit, setUnit] = useState<Origin | undefined>(defaultUnit)
  // 3. Document Audience (Student / Faculty)
  const [audience, setAudience] = useState<DocumentType['audience'] | undefined>(defaultAudience)
  // 4. Document Routing Sequence (default: COLLEGE DEAN → DEPARTMENT CHAIRPERSON → OVCAF → OVCSAS → OC)
  const [routingSteps, setRoutingSteps] = useState<OfficeId[]>(() => [...FULL_UNIVERSITY_ROUTE])
  // 5. Document Template (.pdf / .doc / .docx)
  const [templateFile, setTemplateFile] = useState<File | undefined>(undefined)
  // 6. Bulk & Expert-System Required Forms (starts empty for clean bulk upload)
  const [forms, setForms] = useState<RequiredFormDraft[]>([])

  // Expert System & MOO Reference UI State
  const [isMooRefOpen, setIsMooRefOpen] = useState(false)
  const [pinnedMooServiceId, setPinnedMooServiceId] = useState<string | null>(null)
  const [isDraggingBulk, setIsDraggingBulk] = useState(false)
  const [scanSummary, setScanSummary] = useState<BulkScanSummary | null>(null)
  const [filterTab, setFilterTab] = useState<FormFilterTab>('all')
  const [formSearch, setFormSearch] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_ROWS)

  // Submission & Upload Queue State
  const [busy, setBusy] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formBannerError, setFormBannerError] = useState('')

  // Auto-detect CESS MOO 2025 service from typed Document Title + Audience
  const detectedMatch = useMemo(
    () => matchMooDocumentService(title, audience),
    [title, audience],
  )
  const detectedService = detectedMatch?.service ?? null

  const activeMooService = useMemo<MooDocumentService | null>(() => {
    if (pinnedMooServiceId) {
      return MOO_DOCUMENT_SERVICES.find((s) => s.id === pinnedMooServiceId) ?? detectedService
    }
    return detectedService
  }, [pinnedMooServiceId, detectedService])

  // Track duplicate formal names so accidental double-uploads stand out
  const duplicateKeyCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of forms) {
      const key = normalizeNameKey(row.name)
      if (!key) continue
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [forms])

  const counts = useMemo(() => {
    let matched = 0
    let review = 0
    let duplicates = 0
    for (const row of forms) {
      if (row.origin === 'expert-matched' || row.origin === 'moo-checklist') matched += 1
      if (row.origin === 'expert-fallback' || !row.name.trim()) review += 1
      const key = normalizeNameKey(row.name)
      if (key && (duplicateKeyCounts.get(key) ?? 0) > 1) duplicates += 1
    }
    return { matched, review, duplicates }
  }, [forms, duplicateKeyCounts])

  const filteredForms = useMemo(() => {
    const q = formSearch.trim().toLowerCase()
    return forms.filter((row) => {
      if (filterTab === 'matched' && row.origin !== 'expert-matched' && row.origin !== 'moo-checklist') {
        return false
      }
      if (filterTab === 'review' && row.origin !== 'expert-fallback' && row.name.trim()) {
        return false
      }
      if (filterTab === 'duplicates') {
        const key = normalizeNameKey(row.name)
        if (!key || (duplicateKeyCounts.get(key) ?? 0) <= 1) return false
      }
      if (q) {
        const matchesName = row.name.toLowerCase().includes(q)
        const matchesFile = row.file?.name.toLowerCase().includes(q) ?? false
        const matchesSource = row.whereToGet.toLowerCase().includes(q)
        if (!matchesName && !matchesFile && !matchesSource) return false
      }
      return true
    })
  }, [forms, filterTab, formSearch, duplicateKeyCounts])

  const visibleForms = useMemo(
    () => filteredForms.slice(0, visibleLimit),
    [filteredForms, visibleLimit],
  )

  const hasRescannableFiles = useMemo(() => {
    if (!activeMooService) return false
    return forms.some(
      (row) =>
        !!row.file &&
        !row.nameEdited &&
        (!row.matchedRuleId || !activeMooService.requiredForms.some((r) => r.id === row.matchedRuleId)),
    )
  }, [forms, activeMooService])

  const clearError = (key: string) => {
    setErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const updateFormRow = (id: string, patch: Partial<RequiredFormDraft>) => {
    setForms((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  const handleAddManualForm = () => {
    clearError('forms')
    setForms((rows) => [...rows, createManualForm()])
    setFilterTab('all')
    setVisibleLimit((prev) => Math.max(prev, forms.length + 1))
  }

  const handleRemoveFormRow = (id: string) => {
    setForms((rows) => rows.filter((row) => row.id !== id))
    clearError(`form-name-${id}`)
    clearError(`form-file-${id}`)
  }

  const handleTemplateSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    if (!TEMPLATE_EXT_RE.test(file.name)) {
      setErrors((prev) => ({
        ...prev,
        template: `Unsupported file "${file.name}". Please upload a .pdf, .doc, or .docx template.`,
      }))
      return
    }
    if (file.size === 0 || file.size > MAX_FILE_MB * 1024 * 1024) {
      setErrors((prev) => ({
        ...prev,
        template: `Template file must be non-empty and under ${MAX_FILE_MB} MB.`,
      }))
      return
    }

    clearError('template')
    setTemplateFile(file)
  }

  /**
   * Bulk-attachment Expert System ingestion:
   * Scans every dropped/selected file, formally renames via CESS MOO 2025 rules,
   * auto-fills "Where to Get", and attaches directly to matching empty checklist slots.
   */
  const ingestBulkFiles = (rawFiles: FileList | File[]) => {
    const list = Array.from(rawFiles)
    if (list.length === 0) return

    const validFiles: File[] = []
    const skipped: string[] = []

    for (const file of list) {
      if (!REQUIREMENT_EXT_RE.test(file.name)) {
        skipped.push(`${file.name} (unsupported format)`)
        continue
      }
      if (file.size === 0 || file.size > MAX_FILE_MB * 1024 * 1024) {
        skipped.push(`${file.name} (must be > 0 B and ≤ ${MAX_FILE_MB} MB)`)
        continue
      }
      validFiles.push(file)
    }

    if (validFiles.length === 0) {
      setScanSummary({
        total: 0,
        matched: 0,
        merged: 0,
        review: 0,
        skipped,
      })
      return
    }

    clearError('forms')
    if (formBannerError) setFormBannerError('')

    let matched = 0
    let merged = 0
    let review = 0

    setForms((prev) => {
      const next = [...prev]

      for (const file of validFiles) {
        const result = classifyRequiredFormFile(file.name, activeMooService)
        const isMatched = result.confidence !== 'unmatched'
        if (isMatched) matched += 1
        else review += 1

        const suggestedKey = normalizeNameKey(result.suggestedName)

        // Merge into an existing unattached checklist/manual slot if it matches
        const slotIndex = next.findIndex((existing) => {
          if (existing.file) return false
          if (result.matchedRuleId && existing.matchedRuleId === result.matchedRuleId) return true
          const existingKey = normalizeNameKey(existing.name)
          return !!existingKey && existingKey === suggestedKey
        })

        if (slotIndex >= 0) {
          const target = next[slotIndex]
          next[slotIndex] = {
            ...target,
            file,
            name: target.name.trim() || result.suggestedName,
            whereToGet: target.whereToGet.trim() || result.suggestedWhereToGet,
            origin: isMatched ? 'expert-matched' : 'expert-fallback',
            inferenceReason: result.reason,
            matchedRuleId: result.matchedRuleId ?? target.matchedRuleId,
          }
          merged += 1
        } else {
          next.push({
            id: crypto.randomUUID(),
            name: result.suggestedName,
            file,
            whereToGet: result.suggestedWhereToGet,
            origin: isMatched ? 'expert-matched' : 'expert-fallback',
            inferenceReason: result.reason,
            matchedRuleId: result.matchedRuleId,
          })
        }
      }

      return next
    })

    setScanSummary({
      total: validFiles.length,
      matched,
      merged,
      review,
      skipped,
    })
    setFilterTab('all')
  }

  const handleBulkInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      ingestBulkFiles(e.target.files)
    }
    e.target.value = ''
  }

  const handleBulkDragOver = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    if (!busy && !isDraggingBulk) setIsDraggingBulk(true)
  }

  const handleBulkDragLeave = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    if (isDraggingBulk) setIsDraggingBulk(false)
  }

  const handleBulkDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    setIsDraggingBulk(false)
    if (busy) return
    if (e.dataTransfer.files?.length) {
      ingestBulkFiles(e.dataTransfer.files)
    }
  }

  const handleSingleRowFileSelect = (rowId: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    const errKey = `form-file-${rowId}`
    if (!REQUIREMENT_EXT_RE.test(file.name)) {
      setErrors((prev) => ({
        ...prev,
        [errKey]: `Unsupported file "${file.name}". Accepted formats: PDF, DOC, or DOCX.`,
      }))
      return
    }
    if (file.size === 0 || file.size > MAX_FILE_MB * 1024 * 1024) {
      setErrors((prev) => ({
        ...prev,
        [errKey]: `Attachment must be non-empty and under ${MAX_FILE_MB} MB.`,
      }))
      return
    }

    clearError(errKey)
    setForms((rows) =>
      rows.map((row) => {
        if (row.id !== rowId) return row
        if (row.name.trim()) {
          return { ...row, file }
        }
        // Empty manual row: run Expert System to auto-name it!
        const result = classifyRequiredFormFile(file.name, activeMooService)
        return {
          ...row,
          file,
          name: result.suggestedName,
          whereToGet: row.whereToGet.trim() || result.suggestedWhereToGet,
          origin: result.confidence !== 'unmatched' ? 'expert-matched' : 'expert-fallback',
          inferenceReason: result.reason,
          matchedRuleId: result.matchedRuleId,
        }
      }),
    )
    clearError(`form-name-${rowId}`)
  }

  const handleRescanWithActiveMoo = () => {
    if (!activeMooService) return
    let upgraded = 0
    setForms((rows) =>
      rows.map((row) => {
        if (!row.file || row.nameEdited) return row
        const result = classifyRequiredFormFile(row.file.name, activeMooService)
        if (result.confidence === 'unmatched') return row
        if (result.suggestedName !== row.name || result.matchedRuleId !== row.matchedRuleId) {
          upgraded += 1
        }
        return {
          ...row,
          name: result.suggestedName,
          whereToGet: row.whereToGet.trim() || result.suggestedWhereToGet,
          origin: 'expert-matched',
          inferenceReason: result.reason,
          matchedRuleId: result.matchedRuleId,
        }
      }),
    )
    toast.info(
      'Expert System Re-Scan Complete',
      upgraded > 0
        ? `Updated ${upgraded} ${upgraded === 1 ? 'form' : 'forms'} using ${activeMooService.title} (CESS MOO 2025) rules.`
        : `All attached forms are already aligned with ${activeMooService.title} rules.`,
    )
  }

  const handleLoadMooChecklist = (service: MooDocumentService) => {
    setPinnedMooServiceId(service.id)
    clearError('forms')
    if (formBannerError) setFormBannerError('')

    let added = 0
    setForms((prev) => {
      const next = [...prev]
      for (const rule of service.requiredForms) {
        const ruleKey = normalizeNameKey(rule.name)
        const alreadyExists = next.some(
          (row) => row.matchedRuleId === rule.id || normalizeNameKey(row.name) === ruleKey,
        )
        if (alreadyExists) continue
        next.push({
          id: crypto.randomUUID(),
          name: rule.name,
          whereToGet: rule.whereToSecure,
          origin: 'moo-checklist',
          inferenceReason: `Loaded from CESS MOO 2025 — ${service.title} (p. ${service.mooPage})`,
          matchedRuleId: rule.id,
        })
        added += 1
      }
      return next
    })

    if (added > 0) {
      toast.success(
        'MOO Checklist Loaded',
        `Added ${added} official required ${added === 1 ? 'form' : 'forms'} for "${service.title}". Drop files anytime to auto-attach them to matching slots.`,
      )
      setFilterTab('all')
    }
  }

  const handleAddSingleMooForm = (service: MooDocumentService, rule: MooFormRule) => {
    setPinnedMooServiceId(service.id)
    clearError('forms')
    setForms((prev) => {
      const ruleKey = normalizeNameKey(rule.name)
      const exists = prev.some(
        (row) => row.matchedRuleId === rule.id || normalizeNameKey(row.name) === ruleKey,
      )
      if (exists) return prev
      return [
        ...prev,
        {
          id: crypto.randomUUID(),
          name: rule.name,
          whereToGet: rule.whereToSecure,
          origin: 'moo-checklist',
          inferenceReason: `Loaded from CESS MOO 2025 — ${service.title} (p. ${service.mooPage})`,
          matchedRuleId: rule.id,
        },
      ]
    })
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return

    const nextErrors: Record<string, string> = {}

    if (!title.trim()) {
      nextErrors.title = 'Please enter a Document Title for this folder.'
    }
    if (!unit) {
      nextErrors.unit = 'Please select the owning Document Unit (CESS or IDS).'
    }
    if (!audience) {
      nextErrors.audience = 'Please select the Document Audience (Student or Faculty).'
    }
    if (routingSteps.length === 0) {
      nextErrors.routing = 'Please select at least one office in the document routing sequence.'
    }

    if (templateFile) {
      if (!TEMPLATE_EXT_RE.test(templateFile.name)) {
        nextErrors.template = 'Document Template must be a .pdf, .doc, or .docx file.'
      } else if (templateFile.size === 0 || templateFile.size > MAX_FILE_MB * 1024 * 1024) {
        nextErrors.template = `Document Template must be non-empty and up to ${MAX_FILE_MB} MB.`
      }
    }

    if (forms.length === 0) {
      nextErrors.forms = 'Please bulk-attach files, load a CESS MOO checklist, or add at least one required form.'
    } else {
      forms.forEach((row) => {
        if (!row.name.trim()) {
          nextErrors[`form-name-${row.id}`] = 'Form Name is required.'
        }
        if (row.file) {
          if (!REQUIREMENT_EXT_RE.test(row.file.name)) {
            nextErrors[`form-file-${row.id}`] = 'Accepted formats: PDF, DOC, or DOCX.'
          } else if (row.file.size === 0 || row.file.size > MAX_FILE_MB * 1024 * 1024) {
            nextErrors[`form-file-${row.id}`] = `File must be non-empty and up to ${MAX_FILE_MB} MB.`
          }
        }
      })
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      setFilterTab('all')
      setFormBannerError('Please complete all required fields highlighted below before creating the folder.')
      return
    }

    if (!unit || !audience) return

    setErrors({})
    setFormBannerError('')
    setBusy(true)

    try {
      // Upload optional document template (.pdf / .doc / .docx)
      const uploadedTemplate = templateFile
        ? await uploadDocumentTypeFile(templateFile, 'template')
        : undefined

      // Upload required form attachments using a concurrency-limited batch queue
      // so large bulk attachments (50–500+ files) never overwhelm the browser or API.
      const totalFilesToUpload = forms.filter((row) => !!row.file).length
      if (totalFilesToUpload > 0) {
        setUploadProgress({ done: 0, total: totalFilesToUpload })
      }

      const requirements: DocumentType['requirements'] = new Array(forms.length)
      let cursor = 0
      let completedUploads = 0
      const workerCount = Math.min(UPLOAD_CONCURRENCY, Math.max(1, forms.length))

      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < forms.length) {
            const idx = cursor
            cursor += 1
            const row = forms[idx]
            const uploadedForm = row.file
              ? await uploadDocumentTypeFile(row.file, 'requirement')
              : undefined
            if (row.file) {
              completedUploads += 1
              setUploadProgress({ done: completedUploads, total: totalFilesToUpload })
            }
            requirements[idx] = {
              id: row.id,
              label: row.name.trim(),
              required: true,
              source: row.whereToGet.trim() || undefined,
              formName: uploadedForm?.fileName,
              formUrl: uploadedForm?.fileUrl,
            }
          }
        }),
      )

      const created = await api.saveDocumentType(user, {
        id: `dt-${crypto.randomUUID()}`,
        name: title.trim(),
        unit,
        audience,
        summary: `${unit} ${audience === 'student' ? 'Student' : 'Faculty'} document folder — ${requirements.length} required ${requirements.length === 1 ? 'form' : 'forms'}.`,
        requirements,
        processingDays: [3, 5],
        higherApproval: [],
        cessRoute: unit === 'CESS' ? [...routingSteps] : [],
        idsRoute: unit === 'IDS' ? [...routingSteps] : [],
        templateName: uploadedTemplate?.fileName,
        templateUrl: uploadedTemplate?.fileUrl,
      })

      toast.success(
        'Document Folder Created',
        `"${created.name}" (${unit} · ${audience === 'student' ? 'Student' : 'Faculty'}) is now live with ${requirements.length} required ${requirements.length === 1 ? 'form' : 'forms'}.`,
      )
      onCreated(created, unit)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create document folder. Please try again.'
      setFormBannerError(msg)
      toast.error('Folder Creation Failed', msg)
      setUploadProgress(null)
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog
        open
        onClose={() => {
          if (isMooRefOpen) return
          onClose()
        }}
        busy={busy}
        size="xl"
        title="Create Document Folder"
        description="Configure a new document transaction folder, upload its official template, and bulk-attach required supporting forms for requesters."
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {uploadProgress && (
                <div className="max-w-xs space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-brand-800">
                    <span>Uploading form attachments…</span>
                    <span>
                      {uploadProgress.done} / {uploadProgress.total}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-brand-100">
                    <div
                      className="h-full rounded-full bg-brand-700 transition-all duration-150"
                      style={{
                        width: `${Math.round((uploadProgress.done / Math.max(uploadProgress.total, 1)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                form="create-document-folder-form"
                type="submit"
                icon={FolderPlus}
                loading={busy}
                loadingText={
                  uploadProgress
                    ? `Uploading ${uploadProgress.done}/${uploadProgress.total}…`
                    : 'Creating folder…'
                }
              >
                Create Folder
              </Button>
            </div>
          </div>
        }
      >
        <form id="create-document-folder-form" onSubmit={handleSubmit} noValidate className="space-y-6">
          {formBannerError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-danger-200 bg-danger-50/80 px-4 py-3 text-xs font-medium text-danger-800"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger-600" aria-hidden />
              <span>{formBannerError}</span>
            </div>
          )}

          <fieldset disabled={busy} className="min-w-0 space-y-6">
            {/* ================================================================= */}
            {/* 1. DOCUMENT TITLE                                                 */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5">
              <Field
                label="Document Title"
                required
                error={errors.title}
                hint="This title is displayed as the folder name in both the repository and requester views."
              >
                <Input
                  type="text"
                  required
                  maxLength={160}
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    setPinnedMooServiceId(null)
                    clearError('title')
                    if (formBannerError) setFormBannerError('')
                  }}
                  placeholder="e.g. Adding/Dropping/Changing of Subject"
                  data-autofocus
                />
              </Field>
            </section>

            {/* ================================================================= */}
            {/* 2. DOCUMENT UNIT (CESS / IDS)                                     */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink-950">Document Unit</h3>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Select which academic unit owns and routes this document folder.
                  </p>
                </div>
                <span
                  className={cn(
                    'shrink-0 text-xs font-semibold',
                    errors.unit ? 'font-bold text-danger-600' : 'text-brand-700',
                  )}
                >
                  Required
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Document Unit">
                {(
                  [
                    {
                      value: 'CESS' as const,
                      title: 'CESS',
                      subtitle: 'College of Education and Social Sciences',
                      icon: Building2,
                    },
                    {
                      value: 'IDS' as const,
                      title: 'IDS',
                      subtitle: 'Integrated Developmental School',
                      icon: School,
                    },
                  ]
                ).map(({ value, title: cardTitle, subtitle, icon: Icon }) => {
                  const selected = unit === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setUnit(value)
                        clearError('unit')
                        if (formBannerError) setFormBannerError('')
                      }}
                      className={cn(
                        'group relative flex items-start gap-3.5 rounded-xl border p-3.5 text-left transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-1',
                        selected
                          ? 'border-brand-700 bg-brand-50/75 shadow-xs ring-1 ring-brand-700/20'
                          : errors.unit
                          ? 'border-danger-300 bg-white hover:border-brand-400 hover:bg-brand-50/30'
                          : 'border-ink-200 bg-white hover:border-brand-300 hover:bg-ink-50/60',
                      )}
                    >
                      <span
                        className={cn(
                          'grid size-10 shrink-0 place-items-center rounded-lg transition-colors',
                          selected
                            ? 'bg-brand-800 text-white shadow-2xs'
                            : 'bg-ink-100 text-ink-600 group-hover:bg-brand-100 group-hover:text-brand-800',
                        )}
                      >
                        <Icon className="size-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1 pr-6">
                        <span
                          className={cn(
                            'block text-sm font-bold',
                            selected ? 'text-brand-950' : 'text-ink-900',
                          )}
                        >
                          {cardTitle}
                        </span>
                        <span className="mt-0.5 block text-xs leading-snug text-ink-500">
                          {subtitle}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'absolute right-3.5 top-3.5 grid size-5 place-items-center rounded-full border transition-all',
                          selected
                            ? 'border-brand-800 bg-brand-800 text-white'
                            : 'border-ink-300 bg-white text-transparent',
                        )}
                      >
                        <Check className="size-3" strokeWidth={3} aria-hidden />
                      </span>
                    </button>
                  )
                })}
              </div>

              {errors.unit && (
                <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errors.unit}</span>
                </p>
              )}
            </section>

            {/* ================================================================= */}
            {/* 3. DOCUMENT AUDIENCE (STUDENT / FACULTY)                          */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink-950">Document Audience</h3>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Determines which users can view, download forms from, and submit requests under this folder.
                  </p>
                </div>
                <span
                  className={cn(
                    'shrink-0 text-xs font-semibold',
                    errors.audience ? 'font-bold text-danger-600' : 'text-brand-700',
                  )}
                >
                  Required
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Document Audience">
                {(
                  [
                    {
                      value: 'student' as const,
                      title: 'Student Folder',
                      subtitle: 'Only students can view and select this document type',
                      icon: GraduationCap,
                    },
                    {
                      value: 'faculty' as const,
                      title: 'Faculty Folder',
                      subtitle: 'Only faculty members can view and select this document type',
                      icon: Users,
                    },
                  ]
                ).map(({ value, title: cardTitle, subtitle, icon: Icon }) => {
                  const selected = audience === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setAudience(value)
                        clearError('audience')
                        if (formBannerError) setFormBannerError('')
                      }}
                      className={cn(
                        'group relative flex items-start gap-3.5 rounded-xl border p-3.5 text-left transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-1',
                        selected
                          ? 'border-brand-700 bg-brand-50/75 shadow-xs ring-1 ring-brand-700/20'
                          : errors.audience
                          ? 'border-danger-300 bg-white hover:border-brand-400 hover:bg-brand-50/30'
                          : 'border-ink-200 bg-white hover:border-brand-300 hover:bg-ink-50/60',
                      )}
                    >
                      <span
                        className={cn(
                          'grid size-10 shrink-0 place-items-center rounded-lg transition-colors',
                          selected
                            ? 'bg-brand-800 text-white shadow-2xs'
                            : 'bg-ink-100 text-ink-600 group-hover:bg-brand-100 group-hover:text-brand-800',
                        )}
                      >
                        <Icon className="size-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1 pr-6">
                        <span
                          className={cn(
                            'block text-sm font-bold',
                            selected ? 'text-brand-950' : 'text-ink-900',
                          )}
                        >
                          {cardTitle}
                        </span>
                        <span className="mt-0.5 block text-xs leading-snug text-ink-500">
                          {subtitle}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'absolute right-3.5 top-3.5 grid size-5 place-items-center rounded-full border transition-all',
                          selected
                            ? 'border-brand-800 bg-brand-800 text-white'
                            : 'border-ink-300 bg-white text-transparent',
                        )}
                      >
                        <Check className="size-3" strokeWidth={3} aria-hidden />
                      </span>
                    </button>
                  )
                })}
              </div>

              {errors.audience && (
                <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errors.audience}</span>
                </p>
              )}
            </section>

            {/* ================================================================= */}
            {/* 4. DOCUMENT ROUTING PROCESS                                       */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink-950">
                    <GitBranch className="size-4 text-brand-700" aria-hidden />
                    Document Routing Process
                  </h3>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Configure the exact offices and order to which requests in this folder will be forwarded.
                  </p>
                </div>
                <span
                  className={cn(
                    'shrink-0 text-xs font-semibold',
                    errors.routing ? 'font-bold text-danger-600' : 'text-brand-700',
                  )}
                >
                  Required
                </span>
              </div>

              {/* Add Office Buttons */}
              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-500">
                  Add Office to Route
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {ROUTABLE_OFFICES.map((office) => (
                    <button
                      key={office}
                      type="button"
                      onClick={() => {
                        setRoutingSteps((prev) => [...prev, office])
                        clearError('routing')
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-ink-200 bg-white px-2.5 py-1 text-xs font-semibold text-ink-800 transition-colors hover:border-brand-400 hover:bg-brand-50 hover:text-brand-900"
                    >
                      <Plus className="size-3 text-brand-700" aria-hidden />
                      <span>{OFFICE_LABEL[office]}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Ordered Routing Sequence */}
              <div className="rounded-xl border border-ink-100 bg-ink-50/70 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-ink-600">
                    Forwarding Sequence ({routingSteps.length} {routingSteps.length === 1 ? 'stop' : 'stops'})
                  </span>
                  {routingSteps.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRoutingSteps([])}
                      className="text-[11px] font-semibold text-danger-700 hover:underline"
                    >
                      Clear route
                    </button>
                  )}
                </div>

                {routingSteps.length === 0 ? (
                  <p className="text-xs text-ink-500 py-1">
                    No reviewing offices added yet. Choose a preset above or click offices to build the route.
                  </p>
                ) : (
                  <ol className="space-y-1.5">
                    {routingSteps.map((office, idx) => (
                      <li
                        key={`${office}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs shadow-2xs ring-1 ring-ink-200/70"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-700 text-[10px] font-bold text-white">
                            {idx + 1}
                          </span>
                          <span className="font-bold text-ink-900 truncate">{OFFICE_LABEL[office]}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() =>
                              setRoutingSteps((prev) => {
                                const next = [...prev]
                                ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                                return next
                              })
                            }
                            aria-label={`Move ${OFFICE_LABEL[office]} up`}
                            className="grid size-6 place-items-center rounded text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-30"
                          >
                            <ArrowUp className="size-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={idx === routingSteps.length - 1}
                            onClick={() =>
                              setRoutingSteps((prev) => {
                                const next = [...prev]
                                ;[next[idx], next[idx + 1]] = [next[idx + 1], next[idx]]
                                return next
                              })
                            }
                            aria-label={`Move ${OFFICE_LABEL[office]} down`}
                            className="grid size-6 place-items-center rounded text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-30"
                          >
                            <ArrowDown className="size-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRoutingSteps((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`Remove ${OFFICE_LABEL[office]}`}
                            className="grid size-6 place-items-center rounded text-ink-400 hover:bg-danger-50 hover:text-danger-700"
                          >
                            <X className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}

                {/* Live Flow Preview */}
                {routingSteps.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-2 border-t border-ink-200/70 text-[11px] font-semibold text-brand-900">
                    <span className="rounded bg-white px-1.5 py-0.5 ring-1 ring-ink-200">Secretary Check</span>
                    {routingSteps.map((office, idx) => (
                      <span key={`preview-${office}-${idx}`} className="inline-flex items-center gap-1">
                        <ArrowRight className="size-3 text-ink-400" aria-hidden />
                        <span className="rounded bg-brand-100/80 px-1.5 py-0.5 text-brand-900">
                          {SHORT_OFFICE_LABEL[office]}
                        </span>
                      </span>
                    ))}
                    <ArrowRight className="size-3 text-ink-400" aria-hidden />
                    <span className="rounded bg-emerald-100/80 px-1.5 py-0.5 text-emerald-900">Release</span>
                  </div>
                )}
              </div>

              {errors.routing && (
                <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errors.routing}</span>
                </p>
              )}
            </section>

            {/* ================================================================= */}
            {/* 5. DOCUMENT TEMPLATE ATTACHMENT (.pdf / .doc / .docx, Optional)   */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink-950">Document Template</h3>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Upload a template (.pdf, .doc, or .docx) that requesters can download, accomplish, and submit.
                  </p>
                </div>
                <span className="shrink-0 text-xs font-medium text-ink-500">Optional</span>
              </div>

              {templateFile ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50/60 p-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-800 text-white shadow-2xs">
                      <FileText className="size-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-brand-950" title={templateFile.name}>
                        {templateFile.name}
                      </p>
                      <p className="text-xs text-brand-700">
                        {formatFileSize(templateFile.size)} · Template Ready
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <label className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-xs font-semibold text-brand-800 shadow-2xs transition-colors hover:bg-brand-50">
                      <RefreshCw className="size-3.5" aria-hidden />
                      <span>Replace</span>
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx"
                        className="sr-only"
                        onChange={handleTemplateSelect}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setTemplateFile(undefined)
                        clearError('template')
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-danger-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-danger-700 shadow-2xs transition-colors hover:bg-danger-50"
                      title="Remove template file"
                    >
                      <X className="size-3.5" aria-hidden />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              ) : (
                <label
                  className={cn(
                    'group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all duration-150',
                    errors.template
                      ? 'border-danger-300 bg-danger-50/30 hover:border-danger-400'
                      : 'border-ink-200 bg-ink-50/40 hover:border-brand-400 hover:bg-brand-50/30',
                  )}
                >
                  <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/80 transition-transform duration-150 group-hover:scale-105">
                    <UploadCloud className="size-5" aria-hidden />
                  </span>
                  <span className="mt-2.5 text-sm font-semibold text-brand-900">
                    Click to upload Document Template
                  </span>
                  <span className="mt-1 text-xs text-ink-500">
                    Accepted formats: <strong className="font-semibold text-ink-700">.pdf</strong>,{' '}
                    <strong className="font-semibold text-ink-700">.doc</strong>, or{' '}
                    <strong className="font-semibold text-ink-700">.docx</strong> (max {MAX_FILE_MB} MB)
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx"
                    className="sr-only"
                    onChange={handleTemplateSelect}
                  />
                </label>
              )}

              {errors.template && (
                <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errors.template}</span>
                </p>
              )}
            </section>

            {/* ================================================================= */}
            {/* 6. REQUIRED FORMS (Bulk Attachment + Rule-Based Expert System)    */}
            {/* ================================================================= */}
            <section className="rounded-xl border border-ink-200/80 bg-ink-50/40 p-4 shadow-2xs sm:p-5">
              {/* Section Header with Right-Side CESS MOO Reference Document Icon */}
              <div className="mb-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-ink-950">Required Forms</h3>
                    <Badge tone="brand" dot={false}>
                      {forms.length} {forms.length === 1 ? 'form' : 'forms'}
                    </Badge>
                    {activeMooService && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-semibold text-success-700 ring-1 ring-inset ring-success-200">
                        <Sparkles className="size-3" aria-hidden />
                        <span className="truncate max-w-[240px]">MOO: {activeMooService.title}</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Bulk-attach supporting files to automatically scan and rename them into official CESS MOO 2025 form titles, or click the document icon to view the required forms list.
                  </p>
                </div>

                <Tooltip
                  content={
                    activeMooService
                      ? `View official required forms for "${activeMooService.title}" (CESS MOO 2025)`
                      : 'View CESS MOO 2025 required forms list by document type'
                  }
                  placement="left"
                >
                  <button
                    type="button"
                    onClick={() => setIsMooRefOpen(true)}
                    aria-label="View official CESS MOO required forms list"
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-bold shadow-2xs transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600',
                      activeMooService
                        ? 'border-brand-300 bg-brand-50 text-brand-800 hover:border-brand-500 hover:bg-brand-100/80'
                        : 'border-ink-200 bg-white text-brand-800 hover:border-brand-400 hover:bg-brand-50',
                    )}
                  >
                    <FileText className="size-4 shrink-0 text-brand-700" aria-hidden />
                    {activeMooService && (
                      <span className="rounded-md bg-brand-700 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                        {activeMooService.requiredForms.length}
                      </span>
                    )}
                  </button>
                </Tooltip>
              </div>

              {/* Bulk Drag-and-Drop / Multi-File Dropzone */}
              <label
                onDragOver={handleBulkDragOver}
                onDragLeave={handleBulkDragLeave}
                onDrop={handleBulkDrop}
                className={cn(
                  'group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all duration-150',
                  isDraggingBulk
                    ? 'border-brand-600 bg-brand-50/80 ring-2 ring-brand-600/20'
                    : errors.forms
                      ? 'border-danger-300 bg-danger-50/30 hover:border-danger-400'
                      : 'border-brand-300/90 bg-white hover:border-brand-500 hover:bg-brand-50/30',
                )}
              >
                <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/80 transition-transform duration-150 group-hover:scale-105">
                  <UploadCloud className="size-5" aria-hidden />
                </span>
                <span className="mt-2.5 text-sm font-bold text-brand-950">
                  {isDraggingBulk
                    ? 'Drop files here to scan & formally rename'
                    : 'Drop or click to bulk-attach Required Forms'}
                </span>
                <span className="mt-1 max-w-lg text-xs text-ink-500">
                  Select multiple files at once (<strong className="font-semibold text-ink-700">.pdf</strong>,{' '}
                  <strong className="font-semibold text-ink-700">.doc</strong>,{' '}
                  <strong className="font-semibold text-ink-700">.docx</strong> · max {MAX_FILE_MB} MB each). The rule-based scanner matches filenames against the CESS MOO 2025 catalog and fills formal names &amp; sources automatically.
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx"
                  className="sr-only"
                  onChange={handleBulkInputChange}
                />
              </label>

              {errors.forms && (
                <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-danger-700">
                  <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                  <span>{errors.forms}</span>
                </p>
              )}

              {/* Expert System Scan Summary Banner */}
              {scanSummary && (
                <div className="mt-3 rounded-xl border border-brand-200 bg-white px-3.5 py-2.5 text-xs shadow-2xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <Sparkles className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
                      <div className="space-y-1">
                        <p className="font-semibold text-ink-900">
                          {scanSummary.total > 0 ? (
                            <>
                              Scanned {scanSummary.total} {scanSummary.total === 1 ? 'file' : 'files'}:{' '}
                              <span className="text-success-700">{scanSummary.matched} matched CESS MOO rules</span>
                              {scanSummary.merged > 0 && (
                                <span className="text-brand-700"> ({scanSummary.merged} attached to checklist slots)</span>
                              )}
                              {scanSummary.review > 0 && (
                                <span className="text-warning-700">
                                  {' '}· {scanSummary.review} auto-formatted for review
                                </span>
                              )}
                              .
                            </>
                          ) : (
                            <span className="text-danger-700">No valid files were added from your selection.</span>
                          )}
                        </p>
                        {scanSummary.skipped.length > 0 && (
                          <p className="text-[11px] text-danger-700">
                            Skipped {scanSummary.skipped.length}: {scanSummary.skipped.slice(0, 3).join(', ')}
                            {scanSummary.skipped.length > 3 ? ` +${scanSummary.skipped.length - 3} more` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setScanSummary(null)}
                      aria-label="Dismiss scan summary"
                      className="grid size-6 shrink-0 place-items-center rounded text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  </div>
                </div>
              )}

              {/* Contextual Re-scan Hint (when Document Title matches a MOO service after files were dropped) */}
              {hasRescannableFiles && activeMooService && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-200/80 bg-brand-50/70 px-3.5 py-2 text-xs text-brand-900">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Sparkles className="size-3.5 shrink-0 text-brand-700" aria-hidden />
                    <span>
                      Matched CESS MOO document <strong>{activeMooService.title}</strong> — re-scan attached files with its specific rules?
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleRescanWithActiveMoo}
                    className="inline-flex items-center gap-1 rounded-lg bg-brand-800 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs transition-colors hover:bg-brand-900"
                  >
                    <RefreshCw className="size-3" aria-hidden />
                    <span>Re-scan Files</span>
                  </button>
                </div>
              )}

              {/* Filter & Search Toolbar (appears once forms exist; keeps 50–500 forms manageable) */}
              {forms.length > 0 && (
                <div className="mt-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'all' as const, label: `All (${forms.length})`, show: true },
                          { id: 'matched' as const, label: `MOO Matched (${counts.matched})`, show: counts.matched > 0 },
                          { id: 'review' as const, label: `Needs Review (${counts.review})`, show: counts.review > 0 },
                          { id: 'duplicates' as const, label: `Duplicates (${counts.duplicates})`, show: counts.duplicates > 0 },
                        ]
                      )
                        .filter((t) => t.show)
                        .map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setFilterTab(tab.id)
                              setVisibleLimit(INITIAL_VISIBLE_ROWS)
                            }}
                            className={cn(
                              'rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors',
                              filterTab === tab.id
                                ? 'bg-brand-800 text-white shadow-2xs'
                                : tab.id === 'duplicates'
                                  ? 'bg-danger-50 text-danger-700 ring-1 ring-inset ring-danger-200 hover:bg-danger-100'
                                  : tab.id === 'review'
                                    ? 'bg-warning-50 text-warning-700 ring-1 ring-inset ring-warning-200 hover:bg-warning-100'
                                    : 'bg-white text-ink-600 ring-1 ring-inset ring-ink-200 hover:bg-brand-50 hover:text-brand-800',
                            )}
                          >
                            {tab.label}
                          </button>
                        ))}
                    </div>

                    {forms.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setForms([])
                          setScanSummary(null)
                          setFilterTab('all')
                          setFormSearch('')
                        }}
                        className="text-[11px] font-semibold text-danger-700 hover:underline"
                      >
                        Clear all ({forms.length})
                      </button>
                    )}
                  </div>

                  {forms.length > 5 && (
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden />
                      <input
                        type="text"
                        value={formSearch}
                        onChange={(e) => {
                          setFormSearch(e.target.value)
                          setVisibleLimit(INITIAL_VISIBLE_ROWS)
                        }}
                        placeholder="Search attached required forms by formal name, filename, or office…"
                        className="w-full rounded-lg border border-ink-200 bg-white py-1.5 pl-8 pr-3 text-xs text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                      />
                    </div>
                  )}

                  {/* Compact Scrollable List of Required Forms */}
                  <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
                    {visibleForms.length === 0 ? (
                      <div className="rounded-xl border border-ink-200/80 bg-white px-4 py-6 text-center text-xs text-ink-500">
                        No required forms match the current filter.
                      </div>
                    ) : (
                      visibleForms.map((row) => {
                        const rowNumber = forms.findIndex((f) => f.id === row.id) + 1
                        const nameErr = errors[`form-name-${row.id}`]
                        const fileErr = errors[`form-file-${row.id}`]
                        const nameKey = normalizeNameKey(row.name)
                        const isDuplicate = !!nameKey && (duplicateKeyCounts.get(nameKey) ?? 0) > 1

                        return (
                          <div
                            key={row.id}
                            className={cn(
                              'rounded-xl border bg-white p-3 shadow-2xs transition-colors',
                              nameErr || fileErr
                                ? 'border-danger-300 bg-danger-50/20'
                                : isDuplicate
                                  ? 'border-warning-300 bg-warning-50/20'
                                  : 'border-ink-200/90 hover:border-brand-200',
                            )}
                          >
                            {/* Top Line: Index + Inline Editable Formal Name + Status Badge + Remove */}
                            <div className="flex items-center gap-2">
                              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-brand-800 text-[11px] font-bold text-white">
                                {rowNumber}
                              </span>

                              <input
                                type="text"
                                required
                                maxLength={160}
                                value={row.name}
                                aria-label={`Required Form #${rowNumber} Name`}
                                onChange={(e) => {
                                  updateFormRow(row.id, { name: e.target.value, nameEdited: true })
                                  clearError(`form-name-${row.id}`)
                                  if (formBannerError) setFormBannerError('')
                                }}
                                placeholder="Formal Form Name (e.g. Certificate of Registration)"
                                className={cn(
                                  'min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold text-ink-950 placeholder:font-normal placeholder:text-ink-400 focus:outline-none focus:ring-2',
                                  nameErr
                                    ? 'border-danger-400 bg-danger-50/30 focus:border-danger-500 focus:ring-danger-500/20'
                                    : 'border-ink-200 bg-ink-50/40 focus:border-brand-500 focus:bg-white focus:ring-brand-500/20',
                                )}
                              />

                              {/* Expert System Status Pill with Explainability Tooltip */}
                              <div className="hidden shrink-0 items-center gap-1 sm:flex">
                                {isDuplicate && (
                                  <Tooltip content="Another row has the same formal name — verify this is not a duplicate upload." placement="top">
                                    <span className="inline-flex cursor-help items-center gap-1 rounded-full bg-danger-50 px-2 py-0.5 text-[10px] font-bold text-danger-700 ring-1 ring-inset ring-danger-200">
                                      <AlertTriangle className="size-3" aria-hidden />
                                      Duplicate
                                    </span>
                                  </Tooltip>
                                )}
                                {row.origin === 'expert-matched' && (
                                  <Tooltip content={row.inferenceReason || 'Matched CESS MOO 2025 rule'} placement="top">
                                    <span className="inline-flex cursor-help items-center gap-1 rounded-full bg-success-50 px-2 py-0.5 text-[10px] font-bold text-success-700 ring-1 ring-inset ring-success-200">
                                      <CheckCircle2 className="size-3" aria-hidden />
                                      MOO Matched
                                    </span>
                                  </Tooltip>
                                )}
                                {row.origin === 'moo-checklist' && (
                                  <Tooltip content={row.inferenceReason || 'Loaded from CESS MOO 2025 checklist'} placement="top">
                                    <span className="inline-flex cursor-help items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold text-brand-700 ring-1 ring-inset ring-brand-200">
                                      <FileText className="size-3" aria-hidden />
                                      MOO Checklist
                                    </span>
                                  </Tooltip>
                                )}
                                {row.origin === 'expert-fallback' && (
                                  <Tooltip content={row.inferenceReason || 'Auto-formatted from filename'} placement="top">
                                    <span className="inline-flex cursor-help items-center gap-1 rounded-full bg-warning-50 px-2 py-0.5 text-[10px] font-bold text-warning-700 ring-1 ring-inset ring-warning-200">
                                      <Sparkles className="size-3" aria-hidden />
                                      Auto-formatted
                                    </span>
                                  </Tooltip>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => handleRemoveFormRow(row.id)}
                                className="grid size-7 shrink-0 place-items-center rounded-lg text-ink-400 transition-colors hover:bg-danger-50 hover:text-danger-700"
                                title={`Remove Required Form #${rowNumber}`}
                                aria-label={`Remove Required Form #${rowNumber}`}
                              >
                                <Trash2 className="size-3.5" aria-hidden />
                              </button>
                            </div>

                            {nameErr && (
                              <p role="alert" className="mt-1.5 pl-8 flex items-center gap-1 text-[11px] font-medium text-danger-700">
                                <AlertCircle className="size-3 shrink-0" aria-hidden />
                                <span>{nameErr}</span>
                              </p>
                            )}

                            {/* Second Compact Line: Attached File + Inline Where to Get */}
                            <div className="mt-2 grid gap-2 pl-8 sm:grid-cols-2">
                              {/* File Attachment Chip */}
                              <div className="min-w-0">
                                {row.file ? (
                                  <div className="flex items-center justify-between gap-1.5 rounded-lg border border-brand-200/80 bg-brand-50/50 px-2.5 py-1 text-[11px]">
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <Paperclip className="size-3 shrink-0 text-brand-700" aria-hidden />
                                      <span className="truncate font-semibold text-brand-950" title={row.file.name}>
                                        {row.file.name}
                                      </span>
                                      <span className="shrink-0 text-[10px] text-brand-700">
                                        ({formatFileSize(row.file.size)})
                                      </span>
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1">
                                      <label
                                        className="cursor-pointer rounded px-1 py-0.5 font-semibold text-brand-700 hover:bg-brand-100"
                                        title="Replace attached file"
                                      >
                                        Replace
                                        <input
                                          type="file"
                                          accept=".pdf,.doc,.docx"
                                          className="sr-only"
                                          onChange={(e) => handleSingleRowFileSelect(row.id, e)}
                                        />
                                      </label>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          updateFormRow(row.id, { file: undefined })
                                          clearError(`form-file-${row.id}`)
                                        }}
                                        className="grid size-4 place-items-center rounded text-danger-600 hover:bg-danger-100"
                                        title="Detach file"
                                        aria-label="Detach file"
                                      >
                                        <X className="size-3" aria-hidden />
                                      </button>
                                    </span>
                                  </div>
                                ) : (
                                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-ink-300 bg-ink-50/50 px-2.5 py-1 text-[11px] text-ink-600 transition-colors hover:border-brand-400 hover:bg-brand-50/40 hover:text-brand-800">
                                    <span className="inline-flex items-center gap-1.5 font-semibold">
                                      <UploadCloud className="size-3.5 text-brand-700" aria-hidden />
                                      <span>Attach downloadable copy (Optional)</span>
                                    </span>
                                    <input
                                      type="file"
                                      accept=".pdf,.doc,.docx"
                                      className="sr-only"
                                      onChange={(e) => handleSingleRowFileSelect(row.id, e)}
                                    />
                                  </label>
                                )}
                                {fileErr && (
                                  <p role="alert" className="mt-1 flex items-center gap-1 text-[11px] font-medium text-danger-700">
                                    <AlertCircle className="size-3 shrink-0" aria-hidden />
                                    <span>{fileErr}</span>
                                  </p>
                                )}
                              </div>

                              {/* Compact Inline Where to Get */}
                              <div className="relative min-w-0">
                                <MapPin className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-brand-700" aria-hidden />
                                <input
                                  type="text"
                                  maxLength={240}
                                  value={row.whereToGet}
                                  aria-label={`Where to get Required Form #${rowNumber}`}
                                  onChange={(e) => updateFormRow(row.id, { whereToGet: e.target.value })}
                                  placeholder="Where to get (optional — auto-filled from MOO)"
                                  className="w-full rounded-lg border border-ink-200 bg-white py-1 pl-7 pr-2.5 text-[11px] text-ink-800 placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                                />
                              </div>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>

                  {/* Pagination chunk loader for very large batches (50–500+ forms) */}
                  {filteredForms.length > visibleLimit && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-200 bg-white px-3 py-2 text-xs text-ink-600">
                      <span>
                        Showing <strong>{visibleForms.length}</strong> of <strong>{filteredForms.length}</strong> forms
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setVisibleLimit((prev) => prev + INITIAL_VISIBLE_ROWS)}
                          className="font-bold text-brand-700 hover:underline"
                        >
                          Show +{INITIAL_VISIBLE_ROWS} more
                        </button>
                        <span className="text-ink-300">·</span>
                        <button
                          type="button"
                          onClick={() => setVisibleLimit(filteredForms.length)}
                          className="font-semibold text-ink-600 hover:text-ink-900 hover:underline"
                        >
                          Show all
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Secondary Manual Add Fallback (for non-file requirements like Proof of Payment / Valid ID) */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleAddManualForm}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-brand-300 bg-white px-3 py-1.5 text-xs font-bold text-brand-800 transition-colors hover:border-brand-600 hover:bg-brand-50/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
                >
                  <Plus className="size-3.5" aria-hidden />
                  <span>Add Form Manually (No File)</span>
                </button>
                <span className="text-[11px] text-ink-500">
                  All names and sources remain editable before creating the folder.
                </span>
              </div>
            </section>
          </fieldset>
        </form>
      </Dialog>

      {/* CESS MOO 2025 Official Required Forms Reference Dialog */}
      {isMooRefOpen && (
        <MooRequiredFormsReferenceDialog
          open={isMooRefOpen}
          onClose={() => setIsMooRefOpen(false)}
          documentTitle={title}
          audience={audience}
          detectedService={detectedService}
          pinnedServiceId={pinnedMooServiceId}
          drafts={forms}
          onSelectService={(serviceId) => setPinnedMooServiceId(serviceId)}
          onLoadChecklist={handleLoadMooChecklist}
          onAddSingleForm={handleAddSingleMooForm}
        />
      )}
    </>
  )
}
