import { downloadStoredFile, saveUploadedFile } from '../../lib/storedFiles'
import { downloadFolderForm } from '../../lib/folderForms'
import { availableInUnit } from '../../data/documentTypeUnit'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Info,
  Lock,
  MapPin,
  RefreshCw,
  Route,
  Send,
  UploadCloud,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { DocumentNumberField } from '../../components/DocumentNumberField'
import { Checkbox, Field, InfoTooltip, Input, Select, Textarea, Tooltip } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Badge, Button, ButtonLink, Card, CardHeader, PageHeader } from '../../components/ui'
import { controlNumber, formatRoleTitle } from '../../content/language'
import { formatDateTime } from '../../lib/time'
import { CUSTOM_DOCUMENT_TYPE_LIMIT, customDocumentTypeError, isCustomDocumentType } from '../../data/customDocumentTypes'
import { documentNumberError } from '../../data/documentNumbers'
import { ACCEPTED_EXT, MAX_FILE_MB, type NewFile } from '../../data/engine'
import { api, useDb } from '../../data/store'
import type { DocRecord, DocumentType, Origin, Requirement } from '../../data/types'

interface SelectedFileItem {
  requirementId?: string
  name: string
  sizeKb: number
  fileObj?: File
}

export function NewRequestPage() {
  const [searchParams] = useSearchParams()
  const initialType = searchParams.get('type')
  return <NewRequestForm key={initialType} initialType={initialType} />
}

function NewRequestForm({ initialType }: { initialType: string | null }) {
  const user = useUser()
  const db = useDb()
  const toast = useToast()
  const navigate = useNavigate()

  // Allowed document types for this user's role (REQ-SUB-1)
  const userAudience = user.role === 'student' ? 'student' : 'faculty'

  // Origin is strictly derived from account and affiliation (REQ-SUB-6)
  const derivedOrigin: Origin =
    user.origin ??
    (user.role === 'ids_principal' || user.department.includes('Integrated Developmental School') ? 'IDS' : 'CESS')
  const types = useMemo(() => {
    const filtered = db.documentTypes.filter((t) => t.audience === userAudience && availableInUnit(t, derivedOrigin))
    const standard = filtered.filter((t) => !isCustomDocumentType(t.id))
    const custom = filtered.filter((t) => isCustomDocumentType(t.id))
    return [...standard, ...custom]
  }, [db.documentTypes, userAudience, derivedOrigin])

  useEffect(() => {
    void api.refreshDocumentCatalog()
  }, [])

  // Automatic timestamp preview per acceptance criteria
  const [submissionTimePreview, setSubmissionTimePreview] = useState<string>(() => new Date().toISOString())

  useEffect(() => {
    const timer = setInterval(() => {
      setSubmissionTimePreview(new Date().toISOString())
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const [chosenTypeId, setChosenTypeId] = useState<string | null>(null)
  const selectedTypeId =
    (chosenTypeId && types.some((t) => t.id === chosenTypeId) ? chosenTypeId : undefined) ??
    (initialType && types.some((t) => t.id === initialType) ? initialType : undefined) ??
    types[0]?.id ??
    ''
  const repositoryPath = user.role !== 'student' && user.role !== 'faculty' && selectedTypeId
    ? `/app/my-documents?folder=${selectedTypeId}`
    : '/app/my-documents'
  const selectedType: DocumentType | undefined = types.find((t) => t.id === selectedTypeId)
  const isCustom = isCustomDocumentType(selectedTypeId)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [customTypeName, setCustomTypeName] = useState('')
  const [documentNumber, setDocumentNumber] = useState('')
  const [attachedFiles, setAttachedFiles] = useState<SelectedFileItem[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [fileErrors, setFileErrors] = useState<Record<string, string>>({})
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submissionError, setSubmissionError] = useState('')
  const [submittedDoc, setSubmittedDoc] = useState<DocRecord | null>(null)
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false)

  const [isCertified, setIsCertified] = useState(false)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const [openReqIds, setOpenReqIds] = useState<Record<string, boolean>>({})
  const [draggingReqId, setDraggingReqId] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<{ name: string; url: string } | null>(null)
  const submitAlert = useRef<HTMLParagraphElement>(null)

  const closePreview = () => {
    setPreviewFile((prev) => {
      if (prev?.url.startsWith('blob:')) URL.revokeObjectURL(prev.url)
      return null
    })
  }

  const toggleRequirementAccordion = (reqId: string) => {
    setOpenReqIds((prev) => ({ ...prev, [reqId]: !prev[reqId] }))
  }

  const clearError = (field: string) => {
    setErrors((previous) => {
      const next = { ...previous }
      delete next[field]
      return next
    })
  }

  // Handle switching document type
  const handleTypeChange = (newTypeId: string) => {
    setChosenTypeId(newTypeId)
    setDocumentNumber('')
    setAttachedFiles([])
    setOpenReqIds({})
    setDraggingReqId(null)
    setErrors({})
    setFileErrors({})
    setHasAttemptedSubmit(false)
  }

  // REQ-REQT-9: Download blank official form template for the chosen document type
  const handleDownloadTemplate = (type: DocumentType) => {
    const download = type.templateUrl ? downloadStoredFile(type.templateUrl, type.templateName) : downloadFolderForm(type, derivedOrigin)
    download.catch(() =>
      toast.error('Download unavailable', 'No original template file is available for this request type.'),
    )
  }

  // REQ-SUB-3, REQ-SUB-4: Multiple supporting documents validation (click or drag-and-drop)
  const addSupportingFiles = (files: FileList | File[]) => {
    const chosenFiles = Array.from(files)
    if (chosenFiles.length === 0) return

    const invalidTypes: string[] = []
    const oversized: string[] = []
    const validFiles: SelectedFileItem[] = []

    for (const file of chosenFiles) {
      const sizeKb = Math.round(file.size / 1024)
      const ext = `.${file.name.split('.').pop()?.toLowerCase()}`

      if (!ACCEPTED_EXT.includes(ext)) {
        invalidTypes.push(file.name)
      } else if (sizeKb > MAX_FILE_MB * 1024) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
        oversized.push(`${file.name} (${sizeMb} MB)`)
      } else {
        validFiles.push({
          name: file.name,
          sizeKb,
          fileObj: file,
        })
      }
    }

    if (invalidTypes.length > 0 || oversized.length > 0) {
      const errorDetails: string[] = []
      if (invalidTypes.length > 0) {
        errorDetails.push(`Unsupported format (must be PDF, JPG, PNG): ${invalidTypes.join(', ')}`)
      }
      if (oversized.length > 0) {
        errorDetails.push(`Exceeds 20 MB limit: ${oversized.join(', ')}`)
      }
      const combinedMsg = errorDetails.join('. ')
      setFileErrors((prev) => ({ ...prev, general: combinedMsg }))
      toast.error('File Upload Issue', combinedMsg)
    } else {
      setFileErrors((prev) => {
        const next = { ...prev }
        delete next.general
        return next
      })
    }

    if (validFiles.length > 0) {
      setAttachedFiles((prev) => [...prev, ...validFiles])
      toast.success(
        validFiles.length === 1 ? 'Supporting File Attached' : 'Supporting Files Attached',
        `Added ${validFiles.length} supporting document(s).`,
      )
    }
  }

  const handleSupportingDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDraggingFiles(false)
    if (e.dataTransfer.files?.length) {
      addSupportingFiles(e.dataTransfer.files)
    }
  }

  const attachRequirementFile = (file: File, req: Requirement) => {
    const sizeKb = Math.round(file.size / 1024)
    const ext = `.${file.name.split('.').pop()?.toLowerCase()}`

    if (!ACCEPTED_EXT.includes(ext)) {
      const msg = `“${file.name}” is not a supported file type. Accepted formats: PDF, JPG, PNG.`
      setFileErrors((prev) => ({ ...prev, [req.id]: msg }))
      toast.error('Unsupported File Format', msg)
      return
    }

    if (sizeKb > MAX_FILE_MB * 1024) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
      const msg = `“${file.name}” (${sizeMb} MB) exceeds the 20 MB limit. Please attach a compressed version.`
      setFileErrors((prev) => ({ ...prev, [req.id]: msg }))
      toast.error('File Exceeds Size Limit', msg)
      return
    }

    setFileErrors((prev) => {
      const next = { ...prev }
      delete next[req.id]
      return next
    })

    setAttachedFiles((prev) => {
      const filtered = prev.filter((f) => f.requirementId !== req.id)
      return [
        ...filtered,
        {
          requirementId: req.id,
          name: file.name,
          sizeKb,
          fileObj: file,
        },
      ]
    })

    setErrors((prev) => {
      const next = { ...prev }
      delete next.attachments
      return next
    })
    toast.success('File Attached', `Attached “${file.name}” for ${req.label}.`)
  }

  const handleRequirementDrop = (e: DragEvent<HTMLLabelElement>, req: Requirement) => {
    e.preventDefault()
    e.stopPropagation()
    setDraggingReqId(null)
    const file = e.dataTransfer.files?.[0]
    if (file) attachRequirementFile(file, req)
  }

  // REQ-SUB-3, REQ-SUB-4: File selection with multiple upload support, 20 MB size limit, inline error messages
  const handleFileChosen = (e: ChangeEvent<HTMLInputElement>, req?: Requirement) => {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return

    if (req) {
      attachRequirementFile(fileList[0], req)
    } else {
      addSupportingFiles(fileList)
    }

    e.target.value = ''
  }

  const removeFile = (index: number) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== index))
  }

  const requirements = useMemo(() => {
    if (!selectedType) return []
    const seen = new Set<string>()
    return selectedType.requirements.map((req, idx) => {
      const raw = req.id ? String(req.id).trim() : ''
      const invalid = !raw || raw === 'undefined' || raw === 'null' || seen.has(raw)
      const uniqueId = invalid ? `${selectedType.id}-req-${idx}` : raw
      seen.add(uniqueId)
      return uniqueId === req.id ? req : { ...req, id: uniqueId }
    })
  }, [selectedType])

  const requiredList = requirements.filter((r) => r.required)
  const attachedRequiredCount = requiredList.filter((r) => attachedFiles.some((f) => f.requirementId === r.id)).length
  const allRequiredAttached = attachedRequiredCount === requiredList.length

  const mandatoryMissing = requirements.filter(
    (r) => r.required && !attachedFiles.some((f) => f.requirementId === r.id),
  )

  const isTitleValid = title.trim().length >= 3
  const isDescriptionValid = description.trim().length > 0
  const customTypeError = isCustom ? customDocumentTypeError(customTypeName) : undefined
  const numberError = documentNumberError(documentNumber, selectedType?.documentNumberRequired)
  const isFormComplete = !!selectedType && isTitleValid && isDescriptionValid && !customTypeError && !numberError && allRequiredAttached
  const numberField = (
    <DocumentNumberField
      value={documentNumber}
      required={selectedType?.documentNumberRequired}
      disabled={isSubmitting}
      error={errors.documentNumber}
      onChange={(value) => {
        setDocumentNumber(value)
        if (errors.documentNumber) clearError('documentNumber')
      }}
    />
  )

  const missingItemsSummary: string[] = []
  if (customTypeError) missingItemsSummary.push('Custom document type (required, up to 100 characters)')
  if (numberError) missingItemsSummary.push('Document number')
  if (!title.trim()) {
    missingItemsSummary.push('Title or Subject (required, min 3 characters)')
  } else if (title.trim().length < 3) {
    missingItemsSummary.push('Title or Subject (must be at least 3 characters)')
  }
  if (!description.trim()) {
    missingItemsSummary.push('Description or Purpose of Request (required)')
  }
  mandatoryMissing.forEach((m) => {
    missingItemsSummary.push(`Required form: ${m.label}`)
  })

  const handleFormSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (isSubmitting || submittedDoc) return
    setHasAttemptedSubmit(true)
    const newErrors: Record<string, string> = {}
    if (!selectedType) newErrors.typeId = 'Please select a document type.'
    if (customTypeError) newErrors.customTypeName = customTypeError
    if (numberError) newErrors.documentNumber = numberError

    if (!title.trim()) {
      newErrors.title = 'Please enter a title or subject for this request.'
    } else if (title.trim().length < 3) {
      newErrors.title = 'Title or subject must be at least 3 characters.'
    }

    if (!description.trim()) {
      newErrors.description = 'Please enter a description or purpose for your document request.'
    }

    // Automatic completeness check before submission reaches the College Secretary (REQ-REQT-3)
    if (mandatoryMissing.length > 0) {
      newErrors.attachments = `Please attach the required forms: ${mandatoryMissing.map((m) => m.label).join(', ')}.`
      setOpenReqIds((prev) => {
        const next = { ...prev }
        mandatoryMissing.forEach((m) => {
          next[m.id] = true
        })
        return next
      })
    }

    if (!isCertified) {
      newErrors.certified = 'Please check the certification box before submitting.'
    }

    setErrors(newErrors)
    if (Object.keys(newErrors).length > 0) {
      const form = e.currentTarget
      const firstKey = Object.keys(newErrors)[0]
      const field =
        firstKey === 'attachments'
          ? 'input[data-missing-required]'
          : firstKey === 'certified'
          ? 'input[name="certified"]'
          : `[name="${firstKey}"]`
      requestAnimationFrame(() => form.querySelector<HTMLElement>(field)?.focus())
      if (firstKey === 'certified') {
        toast.error('Institutional Certification Required', 'Please check the certification box to confirm your request details before submitting.')
      }
      return
    }

    if (!selectedType) return

    setSubmissionError('')
    setIsSubmitting(true)
    try {
      const payloadFiles: NewFile[] = await Promise.all(attachedFiles.map(async (f) => ({
        requirementId: f.requirementId,
        name: f.name,
        sizeKb: f.sizeKb,
        fileUrl: f.fileObj ? await saveUploadedFile(f.fileObj) : undefined,
      })))

      const doc = await api.submitRequest(user, {
        typeId: selectedType.id,
        title: title.trim(),
        description: description.trim(),
        customTypeName: isCustom ? customTypeName : undefined,
        documentNumber,
        files: payloadFiles,
      })

      setSubmittedDoc(doc)
      setIsConfirmModalOpen(true)
      toast.success(
        'Request Submitted Successfully',
        `Assigned Control Number: ${controlNumber(doc)}. Your request is saved with status Submitted.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'We could not submit your request. Please try again.'
      setSubmissionError(msg)
      requestAnimationFrame(() => submitAlert.current?.focus())
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="w-full space-y-6">
      <Link
        to={repositoryPath}
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden /> Back to Document Repository
      </Link>

      <PageHeader
        eyebrow="New Submission"
        title="Submit Document Request"
        description="Choose your document type, attach your files, and prepare your request."
      />

      <form onSubmit={handleFormSubmit} noValidate className="space-y-6">
        <div className="grid items-start gap-6 lg:grid-cols-12">
          {/* Main 8-Column Form Stream */}
          <div className="min-w-0 space-y-6 lg:col-span-7 xl:col-span-8">
            {/* Step 1: Document Type Choice & Template Download (REQ-SUB-1, REQ-REQT-9) */}
            <Card className="p-5 sm:p-6">
              <CardHeader
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <span>1. Select Document Type</span>
                    <InfoTooltip content="Choose the document you are requesting." />
                  </span>
                }
              />
          <div className="mt-4 space-y-4">
            <Field
              label="Document Type"
              required
              error={errors.typeId}
              hint="Showing document types available for your role."
            >
              <Select
                name="typeId"
                required
                value={selectedTypeId}
                onChange={(e) => handleTypeChange(e.target.value)}
                className="w-full"
              >
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>

            {isCustom && (
              <Field label="Custom document type" required hint={selectedType?.summary} error={errors.customTypeName}>
                <Input
                  name="customTypeName"
                  required
                  maxLength={CUSTOM_DOCUMENT_TYPE_LIMIT}
                  value={customTypeName}
                  onChange={(event) => {
                    setCustomTypeName(event.target.value)
                    if (errors.customTypeName) clearError('customTypeName')
                  }}
                  placeholder="e.g. Certification of project participation"
                />
              </Field>
            )}

            {selectedType && numberField}

            {selectedType && !isCustom && (
              <div className="rounded-xl bg-brand-50/70 p-4 ring-1 ring-inset ring-brand-100">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold text-brand-900">{selectedType.name}</p>
                      {selectedType.summary && <InfoTooltip content={selectedType.summary} />}
                      <Badge tone={(selectedType.unit ?? derivedOrigin) === 'IDS' ? 'warning' : 'brand'} dot={false}>
                        {selectedType.unit ?? derivedOrigin}
                      </Badge>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-brand-700">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="size-3.5" aria-hidden />
                        Standard processing time: {selectedType.processingDays[0]} to {selectedType.processingDays[1]} working days
                      </span>
                      <span className="text-ink-500">·</span>
                      <span>Document Unit: {selectedType.unit ?? derivedOrigin}</span>
                    </div>
                  </div>

                  {/* REQ-REQT-9: Downloadable blank template for each document type */}
                  <div className="shrink-0">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={Download}
                      onClick={() => handleDownloadTemplate(selectedType)}
                    >
                      Download Form Template
                    </Button>
                    <p className="mt-1 text-right text-[11px] text-ink-500">
                      {selectedType.templateName || 'Word document (.docx)'}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Card>

        {/* Step 2: Request Details (REQ-SUB-2) */}
        <Card className="p-5 sm:p-6">
          <CardHeader
            title={
              <span className="inline-flex items-center gap-1.5">
                <span>2. Requester Information &amp; Request Details</span>
                <InfoTooltip content="Verified requester credentials, derived routing origin, and automatic submission timestamp." />
              </span>
            }
          />
          <div className="mt-4 space-y-4">
            {/* Requester Profile & Automatic Metadata (REQ-SUB-2, REQ-SUB-5, REQ-SUB-6) */}
            <div className="rounded-xl border border-ink-200 bg-ink-50/70 p-4 text-xs lg:hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 pb-3">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-ink-900 text-sm">Requester Information</span>
                  <Badge tone={derivedOrigin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                    {derivedOrigin === 'IDS' ? 'IDS Affiliation' : 'CESS Affiliation'}
                  </Badge>
                </div>
                <div className="flex items-center gap-1.5 text-2xs text-ink-700 font-mono bg-white px-2.5 py-1 rounded-md border border-ink-200 shadow-2xs">
                  <Clock className="size-3 text-brand-600" aria-hidden="true" />
                  <span>Submission Timestamp: <strong>Automatic</strong></span>
                </div>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <span className="block font-semibold text-ink-500">Requester Name</span>
                  <span className="font-bold text-ink-900 text-sm">{user.name}</span>
                </div>
                <div>
                  <span className="block font-semibold text-ink-500">Official University Email</span>
                  <span className="font-medium text-ink-800 break-all">{user.email}</span>
                </div>
                <div>
                  <span className="block font-semibold text-ink-500">Role & Position</span>
                  <span className="font-medium text-ink-800">{user.position} ({formatRoleTitle(user)})</span>
                </div>
                <div>
                  <span className="block font-semibold text-ink-500">Department / Academic Program</span>
                  <span className="font-medium text-ink-800">{user.department}</span>
                </div>
              </div>

              <div className="mt-3.5 grid gap-3 rounded-lg bg-white p-3 border border-ink-100 sm:grid-cols-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-ink-900">Derived Origin:</span>
                  <Badge tone={derivedOrigin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                    {derivedOrigin}
                  </Badge>
                  <InfoTooltip content={`Automatically derived from your institutional affiliation (${user.department}).`} />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-ink-900">Automatic Timestamp:</span>
                  <span className="font-semibold text-brand-800">{formatDateTime(submissionTimePreview)}</span>
                  <InfoTooltip content="System records and seals this timestamp automatically upon submission." />
                </div>
              </div>
            </div>


            {/* Explicit Affiliation & Routing Path Notice (REQ-PM-FEEDBACK-2) */}
            <div className="rounded-xl border border-brand-200 bg-brand-50/70 p-4 text-xs lg:hidden">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-brand-950">
                    {user.role === 'ids_principal'
                      ? '🏫 IDS Principal'
                      : derivedOrigin === 'IDS'
                        ? user.role === 'faculty' ? '🏫 IDS Faculty' : '🏫 IDS Student'
                        : user.role === 'faculty' ? '🏛️ CESS Faculty' : '🏛️ CESS Student'}
                  </span>
                  <Badge tone={derivedOrigin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                    {derivedOrigin === 'IDS' ? 'Integrated Developmental School' : 'College of Education and Social Sciences'}
                  </Badge>
                </div>
                <span className="font-mono text-2xs font-semibold text-brand-700">
                  Routing:{' '}
                  {user.role === 'ids_principal'
                    ? 'Secretary → Chairperson → Dean → Release'
                    : derivedOrigin === 'IDS'
                      ? 'Secretary → Chairperson → IDS Principal → Dean → Release'
                      : 'Secretary → Chairperson → Dean → Release'}
                </span>
              </div>
              <div className="mt-2.5 rounded-lg bg-white p-2.5 ring-1 ring-brand-100 text-ink-700">
                <span className="font-semibold text-ink-900">Official Routing Path: </span>
                {user.role === 'ids_principal' ? (
                  <span>
                    Secretary Check → Chairperson → Dean Endorsement → Release{' '}
                    <span className="text-brand-700 font-medium">(Self-endorsement omitted)</span>
                  </span>
                ) : derivedOrigin === 'IDS' ? (
                  <span>
                    Secretary Check → Chairperson →{' '}
                    <strong className="text-warning-800 underline decoration-warning-400">IDS Principal (Review)</strong>{' '}
                    → Dean Endorsement → Release
                  </span>
                ) : (
                  <span>Secretary Check → Chairperson → Dean Endorsement → Release</span>
                )}
              </div>
              {user.role === 'ids_principal' ? (
                <p className="mt-2 flex items-start gap-1.5 text-2xs text-ink-600">
                  <Info className="size-3.5 shrink-0 text-brand-600 mt-0.5" />
                  <span>
                    <strong>Note:</strong> As the IDS Principal submitting an official document request, your request proceeds to the Chairperson and Dean for endorsement without duplicate self-review.
                  </span>
                </p>
              ) : derivedOrigin === 'IDS' ? (
                <p className="mt-2 flex items-start gap-1.5 text-2xs text-ink-600">
                  <Info className="size-3.5 shrink-0 text-brand-600 mt-0.5" />
                  <span><strong>Note:</strong> As an IDS requester, your document will route through the IDS Principal before the Dean.</span>
                </p>
              ) : (
                <p className="mt-2 flex items-start gap-1.5 text-2xs text-ink-600">
                  <Info className="size-3.5 shrink-0 text-brand-600 mt-0.5" />
                  <span><strong>Note:</strong> As a CESS requester, your document routes through your Department Chairperson and the College Dean.</span>
                </p>
              )}
            </div>

            <Field
              label="Title or Subject"
              required
              error={errors.title}
              hint="Example: Travel to Regional Science Conference in CDO, or Thesis Title Approval — Grade 10 English."
            >
              <Input
                type="text"
                name="title"
                required
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value)
                  if (errors.title) clearError('title')
                }}
                placeholder="Briefly state the document purpose"
              />
            </Field>

            <Field
              label="Description / Purpose of Request"
              required
              error={errors.description}
              hint="Explain the purpose, context, and key details of your document request."
            >
              <Textarea
                rows={3}
                name="description"
                required
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value)
                  if (errors.description) clearError('description')
                }}
                placeholder="Explain why you need this document and include any details useful to the College Secretary."
              />
            </Field>
          </div>
        </Card>

        {/* Step 3: Required Attachments Checklist & Automatic Completeness Check (REQ-REQT-2, REQ-REQT-3, REQ-REQT-7) */}
        {selectedType && (
          <Card className="p-5 sm:p-6">
            <CardHeader
              title={
                <span className="inline-flex items-center gap-1.5">
                  <span>{requiredList.length === 0 ? '3. Supporting Files' : '3. Required Forms & Automatic Completeness Check'}</span>
                  <InfoTooltip
                    content={
                      requiredList.length === 0
                        ? 'Add supporting files if you have them. PDF, JPG and PNG files up to 20 MB are accepted.'
                        : 'The system automatically verifies that all required forms are uploaded before your request is sent to the College Secretary. Accepted formats: PDF, JPG, PNG (max 20 MB per file).'
                    }
                  />
                </span>
              }
            />

            {/* Live Automatic Completeness Indicator (REQ-REQT-3) */}
            {requiredList.length > 0 && <div
              className={`mt-4 rounded-xl p-4 text-xs ring-1 ring-inset transition-all ${
                allRequiredAttached
                  ? 'bg-success-50 text-success-800 ring-success-200'
                  : 'bg-amber-50/70 text-amber-900 ring-amber-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <FileCheck2 className={`size-4.5 shrink-0 ${allRequiredAttached ? 'text-success-600' : 'text-amber-600'}`} aria-hidden />
                  <p className="inline-flex flex-wrap items-center gap-1.5 font-bold text-sm">
                    <span>
                      {allRequiredAttached
                        ? `Automatic Completeness Check: Passed (${attachedRequiredCount} of ${requiredList.length} Required Forms Attached)`
                        : `Automatic Completeness Check: Incomplete (${attachedRequiredCount} of ${requiredList.length} Required Forms Attached)`}
                    </span>
                    <InfoTooltip
                      content={
                        allRequiredAttached
                          ? 'All required forms for this document type have been uploaded. Complete result is verified.'
                          : 'Missing required attachments detected. Incomplete requests cannot advance to the College Secretary.'
                      }
                    />
                  </p>
                </div>
                <Badge tone={allRequiredAttached ? 'success' : 'warning'} dot={false}>
                  {allRequiredAttached ? 'Complete Result: Ready' : 'Incomplete: Cannot Advance'}
                </Badge>
              </div>

              {/* Complete Result Summary Breakdown */}
              {allRequiredAttached && (
                <div className="mt-3 rounded-lg bg-white p-3 ring-1 ring-success-200 text-ink-800">
                  <p className="font-semibold text-success-800 flex items-center gap-1.5 text-2xs uppercase tracking-wider">
                    <CheckCircle2 className="size-3.5 text-success-600" />
                    Verified Required Checklist Items:
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {requiredList.map((r) => {
                      const attached = attachedFiles.find((f) => f.requirementId === r.id)
                      return (
                        <li key={r.id} className="flex items-center justify-between gap-2 text-ink-700">
                          <span className="font-medium">• {r.label}</span>
                          <span className="font-mono text-2xs text-success-700 bg-success-50 px-2 py-0.5 rounded border border-success-200">
                            ✓ {attached?.name} ({attached ? (attached.sizeKb >= 1024 ? `${(attached.sizeKb / 1024).toFixed(1)} MB` : `${attached.sizeKb} KB`) : ''})
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}
            </div>}

            {/* Missing items listed explicitly when attempted or missing (Acceptance Criteria: missing items are listed) */}
            {!isCustom && (hasAttemptedSubmit || mandatoryMissing.length > 0) && missingItemsSummary.length > 0 && (
              <div className="mt-4 rounded-xl bg-danger-50 p-4 text-xs font-medium text-danger-900 ring-1 ring-inset ring-danger-200" role="alert">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger-600" aria-hidden />
                  <div className="flex-1 space-y-2">
                    <div>
                      <p className="inline-flex items-center gap-1.5 font-bold text-sm text-danger-900">
                        <span>Missing Required Items Detected</span>
                        <InfoTooltip content={`The system checks required fields and files against ${selectedType.name} before submission. Incomplete requests cannot advance to the College Secretary until all items are provided.`} />
                      </p>
                    </div>
                    <ul className="list-inside list-disc space-y-1 rounded-lg bg-white/80 p-2.5 text-xs text-danger-800 border border-danger-200">
                      {missingItemsSummary.map((item, idx) => (
                        <li key={idx} className="font-medium">
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            <div className="mt-5 space-y-3.5">
              {requirements.map((req) => {
                const attached = attachedFiles.find((f) => f.requirementId === req.id)
                const hasError = !!fileErrors[req.id] || (errors.attachments && req.required && !attached)
                const isOpen = !!openReqIds[req.id]
                const isDragging = draggingReqId === req.id

                return (
                  <div
                    key={req.id}
                    className={`overflow-hidden rounded-xl border transition-all ${
                      attached
                        ? 'border-success-200 bg-success-50/25'
                        : hasError
                        ? 'border-danger-300 bg-danger-50/20'
                        : isOpen
                        ? 'border-brand-300 bg-white shadow-2xs'
                        : req.required
                        ? 'border-brand-200 bg-white hover:border-brand-300'
                        : 'border-ink-200 bg-ink-50/40 hover:border-ink-300'
                    }`}
                  >
                    {/* Accordion Header */}
                    <div
                      onClick={() => toggleRequirementAccordion(req.id)}
                      className="flex cursor-pointer flex-wrap items-start justify-between gap-3 p-4 select-none"
                    >
                      <div className="min-w-0 flex-1 max-w-xl">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-ink-900">{req.label}</p>
                          {req.why && (
                            <span onClick={(e) => e.stopPropagation()}>
                              <InfoTooltip content={req.why} />
                            </span>
                          )}
                          <Badge tone={req.required ? 'brand' : 'neutral'} dot={false}>
                            {req.required ? 'Required' : 'Optional'}
                          </Badge>
                          {attached && (
                            <Badge tone="success" dot={false}>
                              Attached
                            </Badge>
                          )}
                        </div>
                        {req.source && (
                          <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-brand-700">
                            <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            <span>Where to get it: {req.source}</span>
                          </p>
                        )}
                      </div>

                      {/* Right Accordion Cue — Plain Text + Chevron (Not a Button Pill) */}
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleRequirementAccordion(req.id)
                        }}
                        className={`mt-0.5 inline-flex shrink-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                          attached
                            ? 'text-success-700 hover:text-success-900'
                            : 'text-brand-700 hover:text-brand-900'
                        }`}
                      >
                        {attached ? (
                          <>
                            <CheckCircle2 className="size-3.5 text-success-600" aria-hidden />
                            <span className="max-w-[160px] truncate" title={attached.name}>
                              {attached.name}
                            </span>
                          </>
                        ) : (
                          <>
                            <UploadCloud className="size-3.5" aria-hidden />
                            <span>Attach File</span>
                          </>
                        )}
                        <ChevronDown
                          className={`size-4 transition-transform duration-200 ${
                            isOpen
                              ? attached
                                ? 'rotate-180 text-success-700'
                                : 'rotate-180 text-brand-700'
                              : 'text-ink-400'
                          }`}
                          aria-hidden
                        />
                      </button>
                    </div>

                    {/* Collapsed Error Summary (if closed with an error) */}
                    {!isOpen && fileErrors[req.id] && (
                      <div className="px-4 pb-3.5">
                        <div className="flex items-start gap-2 rounded-lg bg-danger-50 p-2.5 text-xs text-danger-700 ring-1 ring-inset ring-danger-200" role="alert">
                          <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger-600" aria-hidden="true" />
                          <p>{fileErrors[req.id]}</p>
                        </div>
                      </div>
                    )}

                    {/* Expanded Accordion Content: Dedicated Attachment Bin */}
                    {isOpen && (
                      <div className="border-t border-ink-100 bg-ink-50/35 px-4 py-4 space-y-3">
                        {attached ? (
                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success-200 bg-white p-3.5 shadow-2xs">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-success-50 text-success-700 ring-1 ring-inset ring-success-200">
                                <FileText className="size-5" aria-hidden />
                              </span>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-bold text-ink-900" title={attached.name}>
                                  {attached.name}
                                </p>
                                <p className="text-xs text-success-700">
                                  {attached.sizeKb >= 1024 ? `${(attached.sizeKb / 1024).toFixed(1)} MB` : `${attached.sizeKb} KB`} · Ready to submit
                                </p>
                              </div>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                              {attached.fileObj && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const url = URL.createObjectURL(attached.fileObj!)
                                    setPreviewFile({ name: attached.name, url })
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 shadow-2xs transition-colors hover:bg-ink-50"
                                >
                                  <Eye className="size-3.5" aria-hidden />
                                  <span>Preview</span>
                                </button>
                              )}
                              <label className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-xs font-semibold text-brand-800 shadow-2xs transition-colors hover:bg-brand-50">
                                <RefreshCw className="size-3.5" aria-hidden />
                                <span>Replace</span>
                                <input
                                  type="file"
                                  aria-label={`Replace ${req.label}`}
                                  accept=".pdf,.jpg,.jpeg,.png"
                                  className="sr-only"
                                  onChange={(e) => handleFileChosen(e, req)}
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  setAttachedFiles((prev) => prev.filter((f) => f.requirementId !== req.id))
                                  setFileErrors((prev) => {
                                    const next = { ...prev }
                                    delete next[req.id]
                                    return next
                                  })
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-danger-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-danger-700 shadow-2xs transition-colors hover:bg-danger-50"
                                aria-label={`Remove ${attached.name}`}
                              >
                                <X className="size-3.5" aria-hidden />
                                <span>Remove</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <label
                            onDragEnter={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              setDraggingReqId(req.id)
                            }}
                            onDragOver={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              if (draggingReqId !== req.id) setDraggingReqId(req.id)
                            }}
                            onDragLeave={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                setDraggingReqId(null)
                              }
                            }}
                            onDrop={(e) => handleRequirementDrop(e, req)}
                            className={`relative group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all duration-150 focus-within:ring-2 focus-within:ring-brand-600 focus-within:ring-offset-1 ${
                              isDragging
                                ? 'border-brand-600 bg-brand-50/80 ring-2 ring-brand-500/20'
                                : hasError
                                ? 'border-danger-300 bg-danger-50/30 hover:border-danger-400'
                                : 'border-ink-300 bg-white hover:border-brand-500 hover:bg-brand-50/30'
                            }`}
                          >
                            <span
                              className={`grid size-10 place-items-center rounded-xl ring-1 ring-inset transition-transform duration-150 group-hover:scale-105 ${
                                isDragging
                                  ? 'bg-brand-700 text-white ring-brand-700'
                                  : 'bg-brand-50 text-brand-700 ring-brand-200/80'
                              }`}
                            >
                              <UploadCloud className="size-5" aria-hidden />
                            </span>
                            <span className="mt-2.5 text-sm font-bold text-brand-950">
                              {isDragging ? 'Drop file here to attach' : `Click to upload or drag & drop ${req.label}`}
                            </span>
                            <span className="mt-1 text-xs text-ink-500">
                              <strong className="font-semibold text-ink-700">PDF, JPG, or PNG</strong> · Max {MAX_FILE_MB} MB
                            </span>
                            <span className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-xs font-semibold text-brand-800 shadow-2xs transition-colors group-hover:border-brand-300 group-hover:bg-brand-50">
                              <UploadCloud className="size-3.5" aria-hidden />
                              <span>Browse File</span>
                            </span>
                            <input
                              type="file"
                              aria-label={`Attach ${req.label}`}
                              aria-invalid={Boolean(hasError)}
                              data-missing-required={req.required ? '' : undefined}
                              accept=".pdf,.jpg,.jpeg,.png"
                              className="sr-only"
                              onChange={(e) => handleFileChosen(e, req)}
                            />
                          </label>
                        )}

                        {fileErrors[req.id] && (
                          <div className="flex items-start gap-2 rounded-lg bg-danger-50 p-2.5 text-xs text-danger-700 ring-1 ring-inset ring-danger-200" role="alert">
                            <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger-600" aria-hidden="true" />
                            <p>{fileErrors[req.id]}</p>
                          </div>
                        )}

                        {errors.attachments && req.required && !attached && !fileErrors[req.id] && (
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-danger-700">
                            <AlertCircle className="size-3.5 shrink-0 text-danger-600" aria-hidden="true" />
                            <span>This required form must be attached before submitting.</span>
                          </div>
                        )}

                        {/* Bottom-right Blank Form Download Action */}
                        <div className="flex justify-end pt-1">
                          {req.formUrl ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              icon={Download}
                              onClick={() =>
                                downloadStoredFile(req.formUrl, req.formName || req.label).catch(() =>
                                  toast.error('Form download failed', 'Could not download the blank form copy.'),
                                )
                              }
                            >
                              {req.formName ? `Download Blank Form (${req.formName})` : 'Download Blank Form'}
                            </Button>
                          ) : (
                            <Tooltip
                              content={
                                req.source
                                  ? `No blank form available — see "Where to get it" (${req.source})`
                                  : 'No blank form available for this requirement'
                              }
                              delayMs={0}
                            >
                              <button
                                type="button"
                                aria-disabled="true"
                                onClick={(e) => {
                                  e.preventDefault()
                                  e.currentTarget.focus()
                                }}
                                className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-3.5 py-1.5 text-xs font-semibold text-ink-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                              >
                                <Download className="size-3.5" aria-hidden />
                                <span>Download Blank Form</span>
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}

              {/* Supporting documents drag-and-drop bin — shown only when the selected type has no predefined required forms (e.g. "Others") */}
              {requirements.length === 0 && (
                <div className="space-y-3">
                  <label
                    onDragEnter={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      setIsDraggingFiles(true)
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (!isDraggingFiles) setIsDraggingFiles(true)
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setIsDraggingFiles(false)
                      }
                    }}
                    onDrop={handleSupportingDrop}
                    className={`relative group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 py-7 text-center transition-all duration-150 focus-within:ring-2 focus-within:ring-brand-600 focus-within:ring-offset-1 ${
                      isDraggingFiles
                        ? 'border-brand-600 bg-brand-50/80 ring-2 ring-brand-500/20'
                        : fileErrors['general']
                        ? 'border-danger-300 bg-danger-50/30 hover:border-danger-400'
                        : 'border-ink-300 bg-ink-50/40 hover:border-brand-500 hover:bg-brand-50/35'
                    }`}
                  >
                    <span
                      className={`grid size-11 place-items-center rounded-xl ring-1 ring-inset transition-transform duration-150 group-hover:scale-105 ${
                        isDraggingFiles
                          ? 'bg-brand-700 text-white ring-brand-700'
                          : 'bg-brand-50 text-brand-700 ring-brand-200/80'
                      }`}
                    >
                      <UploadCloud className="size-5" aria-hidden />
                    </span>
                    <span className="mt-3 text-sm font-bold text-brand-950">
                      {isDraggingFiles
                        ? 'Drop files here to attach'
                        : 'Click to upload or drag & drop supporting documents'}
                    </span>
                    <span className="mt-1 text-xs text-ink-500">
                      <strong className="font-semibold text-ink-700">PDF, JPG, or PNG</strong> · Multiple files allowed · Max {MAX_FILE_MB} MB each
                    </span>
                    <span className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-xs font-semibold text-brand-800 shadow-2xs transition-colors group-hover:border-brand-300 group-hover:bg-brand-50">
                      <UploadCloud className="size-3.5" aria-hidden />
                      <span>Browse Files</span>
                    </span>
                    <input
                      type="file"
                      multiple
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="sr-only"
                      onChange={(e) => handleFileChosen(e)}
                    />
                  </label>

                  {fileErrors['general'] && (
                    <div className="flex items-start gap-2 rounded-lg bg-danger-50 p-2.5 text-xs text-danger-700 ring-1 ring-inset ring-danger-200" role="alert">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger-600" aria-hidden="true" />
                      <p>{fileErrors['general']}</p>
                    </div>
                  )}

                  {attachedFiles.filter((f) => !f.requirementId).length > 0 && (
                    <div className="space-y-2 pt-1">
                      <p className="text-xs font-bold uppercase tracking-wide text-ink-500">Attached Supporting Documents</p>
                      <ul className="space-y-2">
                        {attachedFiles
                          .map((f, i) => ({ f, i }))
                          .filter(({ f }) => !f.requirementId)
                          .map(({ f, i }) => (
                            <li
                              key={i}
                              className="flex items-center justify-between gap-3 rounded-xl border border-brand-200/80 bg-brand-50/40 px-3.5 py-2.5 text-xs"
                            >
                              <span className="flex min-w-0 items-center gap-2.5">
                                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-brand-700 ring-1 ring-brand-200/80">
                                  <FileText className="size-4" aria-hidden />
                                </span>
                                <span className="min-w-0">
                                  <span className="block truncate font-semibold text-ink-900" title={f.name}>
                                    {f.name}
                                  </span>
                                  <span className="block text-[11px] text-ink-500">
                                    {f.sizeKb >= 1024 ? `${(f.sizeKb / 1024).toFixed(1)} MB` : `${f.sizeKb} KB`}
                                  </span>
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => removeFile(i)}
                                className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-400 transition-colors hover:bg-danger-50 hover:text-danger-600"
                                aria-label={`Remove ${f.name}`}
                                title={`Remove ${f.name}`}
                              >
                                <X className="size-4" aria-hidden />
                              </button>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Subtle inline status & privacy note */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1 text-2xs text-ink-500">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink-700">
                  <FileCheck2 className="size-3.5 text-brand-600" aria-hidden />
                  <span>
                    <strong>{attachedFiles.length}</strong> digital {attachedFiles.length === 1 ? 'copy' : 'copies'} linked to request
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="size-3 text-ink-400" aria-hidden />
                  <span>Access-controlled: Viewable only by you and authorized reviewing offices</span>
                </span>
              </div>
            </div>
          </Card>
        )}

        {/* Informative Submission Summary */}
        <div className="rounded-2xl bg-brand-50/70 p-5 ring-1 ring-inset ring-brand-100">
          <p className="text-sm font-bold text-brand-900">What happens after you submit?</p>
          <p className="mt-1 text-sm leading-relaxed text-ink-600">
            The College Secretary will review {isCustom ? 'the custom document type, purpose, and any supporting files' : 'your details and required files'}. After verification, you can track the request along the <strong>{derivedOrigin}</strong> approval path.
          </p>
        </div>

        {/* Institutional Certification */}
        <div className={`rounded-xl border bg-white p-4 shadow-2xs ${errors.certified ? 'border-danger-300 bg-danger-50/30' : 'border-ink-200'}`}>
          <Checkbox
            name="certified"
            checked={isCertified}
            disabled={isSubmitting}
            onChange={(e) => {
              setIsCertified(e.target.checked)
              if (errors.certified) clearError('certified')
            }}
            label="I certify that my request details and attachments are accurate and complete."
          />
          {errors.certified && (
            <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-danger-700">
              <AlertCircle className="size-3.5 shrink-0 text-danger-600" aria-hidden />
              <span>{errors.certified}</span>
            </p>
          )}
        </div>

        {submissionError && (
          <p ref={submitAlert} role="alert" tabIndex={-1} className="scroll-mt-20 rounded-lg bg-danger-50 p-3 text-sm font-medium text-danger-800">
            {submissionError}
          </p>
        )}

        {/* Form Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {!isFormComplete ? (
              <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg border border-amber-200">
                <AlertCircle className="size-3.5 shrink-0 text-amber-600" />
                <span>Incomplete: {missingItemsSummary.length} required item(s) needed before submission can advance</span>
              </p>
            ) : (
              <p className="flex items-center gap-1.5 text-xs font-semibold text-success-700 bg-success-50 px-3 py-1.5 rounded-lg border border-success-200">
                <CheckCircle2 className="size-3.5 shrink-0 text-success-600" />
                <span>Completeness check passed: Ready to advance to College Secretary</span>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <ButtonLink
              to={user.role === 'ids_principal' ? '/app/for-review' : '/app/my-documents'}
              variant="secondary"
              size="lg"
            >
              Cancel
            </ButtonLink>
            <Button
              type="submit"
              size="lg"
              icon={Send}
              disabled={!!submittedDoc}
              loading={isSubmitting}
              loadingText="Submitting…"
            >
              Submit Request
            </Button>
          </div>
        </div>
      </div>

      {/* Sticky 4-Column Summary & Routing Rail */}
          <div className="hidden min-w-0 space-y-6 lg:sticky lg:top-20 lg:col-span-5 xl:col-span-4 lg:block">
            {/* Requester Profile & Affiliation Card */}
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2 border-b border-ink-100 pb-3">
                <span className="font-bold text-ink-950 text-sm">Requester Information</span>
                <Badge tone={derivedOrigin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                  {derivedOrigin === 'IDS' ? 'IDS Affiliation' : 'CESS Affiliation'}
                </Badge>
              </div>
              <div className="mt-3 space-y-2.5 text-xs">
                <div>
                  <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Requester</span>
                  <span className="font-bold text-ink-900 text-sm">{user.name}</span>
                </div>
                <div>
                  <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Official University Email</span>
                  <span className="font-medium text-ink-800 break-all">{user.email}</span>
                </div>
                <div>
                  <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Role & Position</span>
                  <span className="font-medium text-ink-800">{user.position} ({formatRoleTitle(user)})</span>
                </div>
                <div>
                  <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Department / Academic Program</span>
                  <span className="font-medium text-ink-800">{user.department}</span>
                </div>
                <div className="pt-2 border-t border-ink-100 flex items-center justify-between text-2xs text-ink-500">
                  <span className="flex items-center gap-1">
                    <Clock className="size-3 text-brand-600" aria-hidden="true" />
                    <span>Submission Timestamp</span>
                  </span>
                  <span className="font-semibold text-brand-800 font-mono">Automatic</span>
                </div>
              </div>
            </Card>

            {/* Official Routing Pipeline Card */}
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2 border-b border-ink-100 pb-3">
                <div className="flex items-center gap-1.5">
                  <Route className="size-4 text-brand-600" aria-hidden="true" />
                  <span className="font-bold text-ink-950 text-sm">Official Routing Path</span>
                </div>
                {selectedType && (
                  <span className="text-2xs font-semibold text-brand-700 bg-brand-50 px-2 py-0.5 rounded border border-brand-200">
                    {selectedType.processingDays[0]}–{selectedType.processingDays[1]} days
                  </span>
                )}
              </div>
              <div className="mt-3 text-xs">
                <ol className="relative ml-2.5 space-y-3 border-l-2 border-brand-200 pl-4 text-xs">
                  <li className="relative">
                    <span className="absolute -left-[23px] top-0.5 size-3 rounded-full bg-brand-600 ring-4 ring-white" />
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                      <span>1. College Secretary</span>
                      <InfoTooltip content="Completeness & content verification" />
                    </span>
                  </li>
                  <li className="relative">
                    <span className="absolute -left-[23px] top-0.5 size-3 rounded-full bg-brand-400 ring-4 ring-white" />
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                      <span>2. Department Chairperson</span>
                      <InfoTooltip content="Academic & curricular recommendation" />
                    </span>
                  </li>
                  {derivedOrigin === 'IDS' && user.role !== 'ids_principal' && (
                    <li className="relative">
                      <span className="absolute -left-[23px] top-0.5 size-3 rounded-full bg-warning-500 ring-4 ring-white" />
                      <span className="inline-flex items-center gap-1.5 font-bold text-warning-900">
                        <span>3. IDS Principal Review</span>
                        <InfoTooltip content="Developmental school review & sign-off" />
                      </span>
                    </li>
                  )}
                  <li className="relative">
                    <span className="absolute -left-[23px] top-0.5 size-3 rounded-full bg-brand-300 ring-4 ring-white" />
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                      <span>{derivedOrigin === 'IDS' && user.role !== 'ids_principal' ? '4. College Dean' : '3. College Dean'}</span>
                      <InfoTooltip content="Final collegiate endorsement & seal" />
                    </span>
                  </li>
                  <li className="relative">
                    <span className="absolute -left-[23px] top-0.5 size-3 rounded-full bg-success-500 ring-4 ring-white" />
                    <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                      <span>{derivedOrigin === 'IDS' && user.role !== 'ids_principal' ? '5. Document Release' : '4. Document Release'}</span>
                      <InfoTooltip content="Signed document collection & record" />
                    </span>
                  </li>
                </ol>
              </div>
            </Card>

            {/* Informative Submission Summary */}
            <div className="rounded-2xl bg-brand-50/70 p-4 ring-1 ring-inset ring-brand-100 text-xs">
              <p className="font-bold text-brand-900">What happens next?</p>
              <p className="mt-1 leading-relaxed text-ink-600 text-2xs">
                {isCustom ? 'The College Secretary reviews your purpose and any supporting files before routing your request.' : 'The College Secretary verifies your required files before routing your request.'}
              </p>
            </div>
          </div>
        </div>
      </form>

      {/* Quick File Preview Dialog */}
      {previewFile && (
        <Dialog
          open={!!previewFile}
          onClose={closePreview}
          size="lg"
          title={`Attached File Preview: ${previewFile.name}`}
          footer={
            <div className="flex justify-end w-full">
              <Button variant="secondary" onClick={closePreview}>Close Preview</Button>
            </div>
          }
        >
          <div className="flex flex-col items-center p-2">
            {previewFile.name.toLowerCase().endsWith('.pdf') ? (
              <iframe src={previewFile.url} className="h-[520px] w-full rounded-lg border border-ink-200" title={previewFile.name} />
            ) : (
              <img src={previewFile.url} alt={previewFile.name} className="max-h-[520px] w-auto rounded-lg object-contain shadow-xs" />
            )}
          </div>
        </Dialog>
      )}

      {/* Submission Confirmation Modal (REQ-SUB-5, REQ-SUB-6, REQ-REC-1, REQ-REC-2) */}
      {submittedDoc && (
        <Dialog
          open={isConfirmModalOpen}
          onClose={() => {
            setIsConfirmModalOpen(false)
            navigate(`/app/documents/${submittedDoc.id}?submitted=true`)
          }}
          size="lg"
          title={
            <div className="flex items-center gap-2.5 text-success-800">
              <div className="flex size-9 items-center justify-center rounded-xl bg-success-100 text-success-700">
                <CheckCircle2 className="size-5" />
              </div>
              <h3 className="inline-flex items-center gap-1.5 text-lg font-bold text-ink-950">
                <span>Document Request Submitted</span>
                <InfoTooltip content="Official submission confirmation & assigned tracking credentials" />
              </h3>
            </div>
          }
          footer={
            <div className="flex flex-wrap items-center justify-between gap-3 w-full">
              <Button
                variant="secondary"
                onClick={() => {
                  setIsConfirmModalOpen(false)
                  navigate(repositoryPath)
                }}
              >
                Go to Document Repository
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setIsConfirmModalOpen(false)
                    setTitle('')
                    setDescription('')
                    setCustomTypeName('')
                    setDocumentNumber('')
                    setAttachedFiles([])
                    setErrors({})
                    setFileErrors({})
                    setHasAttemptedSubmit(false)
                    setSubmittedDoc(null)
                    setIsCertified(false)
                    setSubmissionError('')
                  }}
                >
                  Submit Another Request
                </Button>
                <Button
                  onClick={() => {
                    setIsConfirmModalOpen(false)
                    navigate(`/app/documents/${submittedDoc.id}?submitted=true`)
                  }}
                  iconRight={ArrowRight}
                >
                  Track Document & View Details
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-5">
            {/* Control Number Hero Card */}
            <div className="rounded-2xl border-2 border-brand-200 bg-gradient-to-br from-brand-50/70 via-white to-brand-50/30 p-5 text-center">
              <span className="text-2xs font-extrabold uppercase tracking-wider text-brand-700">
                Assigned Official Control Number
              </span>
              <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2.5">
                <span className="font-mono text-2xl sm:text-3xl font-black tracking-tight text-brand-950 selection:bg-brand-200">
                  {controlNumber(submittedDoc)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(controlNumber(submittedDoc))
                    toast.success('Control Number Copied', `Copied ${controlNumber(submittedDoc)} to clipboard.`)
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-brand-700 shadow-2xs ring-1 ring-brand-200 hover:bg-brand-50 transition-colors"
                  title="Copy Control Number"
                >
                  <Copy className="size-3.5" />
                  <span>Copy</span>
                </button>
              </div>
              <p className="mt-2 text-xs text-ink-600">
                This unique Control Number has been registered in the CESS repository. Use it to follow up with the College Secretary or track progress.
              </p>
            </div>

            {/* Official Confirmation Summary Grid (REQ-SUB-5, REQ-SUB-6, REQ-REC-1) */}
            <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-4">
              <h4 className="text-2xs font-bold uppercase tracking-wider text-ink-500 mb-3">
                Official Submission Record Summary
              </h4>
              <div className="grid gap-3 sm:grid-cols-2 text-xs">
                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100">
                  <span className="text-ink-500 font-medium block">Initial Status</span>
                  <div className="mt-1 flex items-center gap-1.5">
                    <Badge tone="brand" dot={false}>Submitted</Badge>
                    <span className="text-2xs text-ink-500">Awaiting Secretary verification</span>
                  </div>
                </div>

                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100">
                  <span className="text-ink-500 font-medium block">Derived Institutional Origin</span>
                  <div className="mt-1 flex items-center gap-1.5 font-bold text-ink-900">
                    <Badge tone={submittedDoc.origin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                      {submittedDoc.origin}
                    </Badge>
                    <span className="text-2xs font-normal text-ink-500">
                      Derived from {user.department}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100">
                  <span className="text-ink-500 font-medium block">Automatic Timestamp</span>
                  <span className="mt-1 font-semibold text-ink-900 block font-mono text-2xs">
                    {formatDateTime(submittedDoc.submittedAt)}
                  </span>
                </div>

                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100">
                  <span className="text-ink-500 font-medium block">Revision Number</span>
                  <span className="mt-1 font-mono font-semibold text-ink-900 block">
                    Revision {String(submittedDoc.revision).padStart(2, '0')} (Initial Submission)
                  </span>
                </div>

                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100 sm:col-span-2">
                  <span className="text-ink-500 font-medium block">Document Type & Title</span>
                  <p className="mt-0.5 font-bold text-ink-900">
                    {selectedType?.name}: <span className="font-semibold text-ink-700">“{submittedDoc.title}”</span>
                  </p>
                </div>

                <div className="rounded-lg bg-white p-2.5 ring-1 ring-ink-100 sm:col-span-2">
                  <span className="text-ink-500 font-medium block">Attached Digital Copies</span>
                  <p className="mt-0.5 text-ink-700">
                    <strong>{submittedDoc.attachments.length}</strong> digital file(s) linked and access-controlled in repository.
                  </p>
                </div>
              </div>
            </div>

            {/* Informative Guidance */}
            <div className="rounded-xl bg-brand-50/70 p-3.5 text-xs text-brand-900 ring-1 ring-inset ring-brand-100 flex items-start gap-2.5">
              <Info className="size-4 shrink-0 text-brand-600 mt-0.5" />
              <div>
                <p className="font-semibold">Next Step: Content Verification</p>
                <p className="mt-0.5 text-ink-600 text-2xs leading-relaxed">
                  The College Secretary will verify the information inside your attachments. Once verified, your request will automatically proceed along the{' '}
                  <strong>{submittedDoc.origin}</strong> routing path. You can find this request anytime in your Document Repository under <strong>{selectedType?.name}</strong>.
                </p>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
