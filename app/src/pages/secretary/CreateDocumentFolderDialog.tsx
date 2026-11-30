import {
  AlertCircle,
  Building2,
  Check,
  FileText,
  FolderPlus,
  GraduationCap,
  MapPin,
  Paperclip,
  Plus,
  RefreshCw,
  School,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react'
import { useState, type ChangeEvent, type FormEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Badge, Button, cn } from '../../components/ui'
import { MAX_FILE_MB } from '../../data/engine'
import { api } from '../../data/store'
import type { DocumentType, Origin } from '../../data/types'
import { uploadDocumentTypeFile } from '../../lib/storedFiles'

interface RequiredFormDraft {
  id: string
  name: string
  file?: File
  whereToGet: string
}

const createBlankForm = (): RequiredFormDraft => ({
  id: crypto.randomUUID(),
  name: '',
  whereToGet: '',
})

const TEMPLATE_EXT_RE = /\.docx?$/i
const REQUIREMENT_EXT_RE = /\.(pdf|docx?)$/i

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export function CreateDocumentFolderDialog({
  onClose,
  onCreated,
  defaultUnit,
}: {
  onClose: () => void
  onCreated: (type: DocumentType, unit: Origin) => void
  defaultUnit?: Origin
}) {
  const user = useUser()
  const toast = useToast()

  // 1. Document Title
  const [title, setTitle] = useState('')
  // 2. Document Unit (CESS / IDS)
  const [unit, setUnit] = useState<Origin | undefined>(defaultUnit)
  // 3. Document Audience (Student / Faculty)
  const [audience, setAudience] = useState<DocumentType['audience'] | undefined>(undefined)
  // 4. Document Template (.doc / .docx)
  const [templateFile, setTemplateFile] = useState<File | undefined>(undefined)
  // 5. Dynamic Required Forms
  const [forms, setForms] = useState<RequiredFormDraft[]>(() => [createBlankForm()])

  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formBannerError, setFormBannerError] = useState('')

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

  const handleAddFormRow = () => {
    setForms((rows) => [...rows, createBlankForm()])
  }

  const handleRemoveFormRow = (id: string) => {
    setForms((rows) => (rows.length > 1 ? rows.filter((row) => row.id !== id) : rows))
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
        template: `Unsupported file "${file.name}". Please upload a .doc or .docx Word template.`,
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

  const handleRequiredFormFileSelect = (rowId: string, e: ChangeEvent<HTMLInputElement>) => {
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
    updateFormRow(rowId, { file })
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

    if (templateFile) {
      if (!TEMPLATE_EXT_RE.test(templateFile.name)) {
        nextErrors.template = 'Document Template must be a .doc or .docx file.'
      } else if (templateFile.size === 0 || templateFile.size > MAX_FILE_MB * 1024 * 1024) {
        nextErrors.template = `Document Template must be non-empty and up to ${MAX_FILE_MB} MB.`
      }
    }

    if (forms.length === 0) {
      nextErrors.forms = 'Please add at least one required form.'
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
      setFormBannerError('Please complete all required fields highlighted below before creating the folder.')
      return
    }

    if (!unit || !audience) return

    setErrors({})
    setFormBannerError('')
    setBusy(true)

    try {
      // Upload optional document template (.doc / .docx)
      const uploadedTemplate = templateFile
        ? await uploadDocumentTypeFile(templateFile, 'template')
        : undefined

      // Upload optional required form attachments (.pdf / .doc / .docx)
      const requirements = await Promise.all(
        forms.map(async (row) => {
          const uploadedForm = row.file
            ? await uploadDocumentTypeFile(row.file, 'requirement')
            : undefined
          return {
            id: row.id,
            label: row.name.trim(),
            required: true,
            source: row.whereToGet.trim() || undefined,
            formName: uploadedForm?.fileName,
            formUrl: uploadedForm?.fileUrl,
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
        cessRoute: unit === 'CESS' ? ['chairperson', 'dean'] : [],
        idsRoute: unit === 'IDS' ? ['chairperson', 'ids_principal', 'dean'] : [],
        templateName: uploadedTemplate?.fileName,
        templateUrl: uploadedTemplate?.fileUrl,
      })

      toast.success(
        'Document Folder Created',
        `"${created.name}" (${unit} · ${audience === 'student' ? 'Student' : 'Faculty'}) is now live in the repository.`,
      )
      onCreated(created, unit)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create document folder. Please try again.'
      setFormBannerError(msg)
      toast.error('Folder Creation Failed', msg)
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={busy}
      size="xl"
      title="Create Document Folder"
      description="Configure a new document transaction folder, upload its official template, and specify all required supporting forms for requesters."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            form="create-document-folder-form"
            type="submit"
            icon={FolderPlus}
            loading={busy}
            loadingText="Creating folder…"
          >
            Create Folder
          </Button>
        </>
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
                    title: 'Student',
                    subtitle: 'Visible and accessible to enrolled students',
                    icon: GraduationCap,
                  },
                  {
                    value: 'faculty' as const,
                    title: 'Faculty',
                    subtitle: 'Visible and accessible to faculty members',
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
          {/* 4. DOCUMENT TEMPLATE ATTACHMENT (.doc / .docx, Optional)          */}
          {/* ================================================================= */}
          <section className="rounded-xl border border-ink-200/80 bg-white p-4 shadow-2xs sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-ink-950">Document Template</h3>
                <p className="mt-0.5 text-xs text-ink-500">
                  Upload an editable Word template (.doc or .docx) that requesters can download, accomplish, and submit.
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
                      {formatFileSize(templateFile.size)} · Word Template Ready
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <label className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-xs font-semibold text-brand-800 shadow-2xs transition-colors hover:bg-brand-50">
                    <RefreshCw className="size-3.5" aria-hidden />
                    <span>Replace</span>
                    <input
                      type="file"
                      accept=".doc,.docx"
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
                  Accepted formats: <strong className="font-semibold text-ink-700">.doc</strong> or{' '}
                  <strong className="font-semibold text-ink-700">.docx</strong> (max {MAX_FILE_MB} MB)
                </span>
                <input
                  type="file"
                  accept=".doc,.docx"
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
          {/* 5. REQUIRED FORMS (Dynamic List)                                  */}
          {/* ================================================================= */}
          <section className="rounded-xl border border-ink-200/80 bg-ink-50/40 p-4 shadow-2xs sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-ink-950">Required Forms</h3>
                  <Badge tone="brand" dot={false}>
                    {forms.length} {forms.length === 1 ? 'form' : 'forms'}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-ink-500">
                  Specify every supporting document requesters must prepare and submit, along with downloadable copies and where to obtain them.
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {forms.map((row, index) => {
                const nameErr = errors[`form-name-${row.id}`]
                const fileErr = errors[`form-file-${row.id}`]
                return (
                  <div
                    key={row.id}
                    className="rounded-xl border border-ink-200 bg-white p-4 shadow-2xs transition-all"
                  >
                    {/* Card Header */}
                    <div className="mb-3.5 flex items-center justify-between gap-2 border-b border-ink-100 pb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="grid size-6 place-items-center rounded-md bg-brand-800 text-xs font-bold text-white">
                          {index + 1}
                        </span>
                        <span className="text-xs font-bold uppercase tracking-wider text-brand-950">
                          Required Form #{index + 1}
                        </span>
                      </div>
                      {forms.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveFormRow(row.id)}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-danger-700 transition-colors hover:bg-danger-50"
                          title={`Remove Required Form #${index + 1}`}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-4">
                      {/* A. Form Name */}
                      <Field label="Form Name" required error={nameErr}>
                        <Input
                          type="text"
                          required
                          maxLength={160}
                          value={row.name}
                          onChange={(e) => {
                            updateFormRow(row.id, { name: e.target.value })
                            clearError(`form-name-${row.id}`)
                            if (formBannerError) setFormBannerError('')
                          }}
                          placeholder="e.g. Certificate of Registration"
                        />
                      </Field>

                      {/* B. Form Attachment (.pdf, .doc, .docx — Optional) */}
                      <div>
                        <div className="mb-2 flex items-center justify-between gap-2 text-sm font-semibold text-ink-800">
                          <span className="inline-flex items-center gap-1.5">
                            <Paperclip className="size-3.5 text-brand-700" aria-hidden />
                            <span>Form Attachment</span>
                          </span>
                          <span className="text-xs font-medium text-ink-500">Optional</span>
                        </div>

                        {row.file ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50/50 px-3 py-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <FileText className="size-4 shrink-0 text-brand-700" aria-hidden />
                              <div className="min-w-0">
                                <p className="truncate text-xs font-bold text-brand-950" title={row.file.name}>
                                  {row.file.name}
                                </p>
                                <p className="text-[11px] text-brand-700">{formatFileSize(row.file.size)}</p>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <label className="relative inline-flex cursor-pointer items-center gap-1 rounded-md border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-brand-800 transition-colors hover:bg-brand-50">
                                <RefreshCw className="size-3" aria-hidden />
                                <span>Replace</span>
                                <input
                                  type="file"
                                  accept=".pdf,.doc,.docx"
                                  className="sr-only"
                                  onChange={(e) => handleRequiredFormFileSelect(row.id, e)}
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  updateFormRow(row.id, { file: undefined })
                                  clearError(`form-file-${row.id}`)
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-danger-200 bg-white px-2 py-1 text-xs font-semibold text-danger-700 transition-colors hover:bg-danger-50"
                                title="Remove attachment"
                              >
                                <X className="size-3" aria-hidden />
                                <span>Remove</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <label
                            className={cn(
                              'relative flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3.5 py-2.5 text-xs transition-colors',
                              fileErr
                                ? 'border-danger-300 bg-danger-50/30 hover:border-danger-400'
                                : 'border-ink-300 bg-ink-50/50 hover:border-brand-400 hover:bg-brand-50/30',
                            )}
                          >
                            <span className="inline-flex items-center gap-2 font-semibold text-brand-800">
                              <UploadCloud className="size-4 text-brand-700" aria-hidden />
                              <span>Attach downloadable form copy</span>
                            </span>
                            <span className="text-[11px] text-ink-500">PDF, DOC, or DOCX (max {MAX_FILE_MB} MB)</span>
                            <input
                              type="file"
                              accept=".pdf,.doc,.docx"
                              className="sr-only"
                              onChange={(e) => handleRequiredFormFileSelect(row.id, e)}
                            />
                          </label>
                        )}

                        {fileErr && (
                          <p role="alert" className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-danger-700">
                            <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                            <span>{fileErr}</span>
                          </p>
                        )}
                      </div>

                      {/* C. Where to Get the Form */}
                      <Field
                        label={
                          <span className="inline-flex items-center gap-1.5">
                            <MapPin className="size-3.5 text-brand-700" aria-hidden />
                            <span>Where to Get the Form</span>
                          </span>
                        }
                        optional
                        hint="Specify an office, department, website link, or instructions so requesters know where to obtain this form."
                      >
                        <Input
                          type="text"
                          maxLength={240}
                          value={row.whereToGet}
                          onChange={(e) => updateFormRow(row.id, { whereToGet: e.target.value })}
                          placeholder="e.g. Available at the CESS Office or Download through the Student Portal"
                        />
                      </Field>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* + Add Required Form Button */}
            <button
              type="button"
              onClick={handleAddFormRow}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand-300 bg-white px-4 py-3 text-sm font-bold text-brand-800 transition-all duration-150 hover:border-brand-600 hover:bg-brand-50/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
            >
              <Plus className="size-4" aria-hidden />
              <span>Add Required Form</span>
            </button>
          </section>
        </fieldset>
      </form>
    </Dialog>
  )
}
