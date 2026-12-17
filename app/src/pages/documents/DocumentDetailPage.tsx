import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  MessageSquare,
  PackageCheck,
  Paperclip,
  PenLine,
  RotateCcw,
  Send,
  ShieldAlert,
  UploadCloud,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { DocumentNumberField } from '../../components/DocumentNumberField'
import { OfficialSignatoriesStrip } from '../../components/OfficialSignatoriesStrip'
import { SignDocumentDialog, SignatureList, SignatureMethodSelector } from '../../components/DocumentSignatures'
import {
  AttachmentList,
  DelayedBadge,
  DocumentPreviewModal,
  RouteProgress,
  StatusBadge,
  WaitingTime,
  formatSize,
} from '../../components/documents'
import { Checkbox, Field, InfoTooltip, Input, Select, Textarea } from '../../components/form'
import { saveUploadedFile } from '../../lib/storedFiles'
import { useToast } from '../../components/Toast'
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  DefinitionList,
  Segmented,
} from '../../components/ui'
import {
  OFFICE_LABEL,
  ROLE_OFFICE,
  controlNumber,
  externalOfficeLabel,
  isRequester,
  locationLabel,
  locationLabelForStaff,
  requesterMessage,
  revisionLabel,
} from '../../content/language'
import { CUSTOM_DOCUMENT_TYPE_LIMIT, customDocumentTypeError, isCustomDocumentType } from '../../data/customDocumentTypes'
import { documentNumberError } from '../../data/documentNumbers'
import { canSignDocument } from '../../data/documentSignatures'
import { ACCEPTED_EXT, APPROVE_DEFER_ROLES, MAX_FILE_MB, reviewOptions, type NewFile, type ReviewKind } from '../../data/engine'
import { daysWaiting, isDelayed, typeOf, userById } from '../../data/selectors'
import { feedbackForDocument } from '../../data/serviceFeedback'
import { api, useDb } from '../../data/store'
import { EXTERNAL_RETURN_OUTCOMES, type ExternalOfficeId, type ExternalReturnOutcome, type OfficeId } from '../../data/types'
import { formatDate, formatDateTime, plural } from '../../lib/time'
import { checkDocumentAccess, downloadPermittedDocument, verifyNonPublicSecureToken } from '../../lib/documentSecurity'
import { ALLOWED_OFFICIAL_SIGNATORY_ROLES, OFFICIAL_OFFICE_LABELS, useDocumentSignatories, type OfficialSignatoryRole } from '../../lib/useDocumentSignatories'

export function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const user = useUser()
  const isStudent = user.role === 'student'
  const db = useDb()
  const toast = useToast()
  const navigate = useNavigate()

  const doc = db.documents.find((d) => d.id === id)
  const { officialSignatories, detectedSignatories } = useDocumentSignatories(doc, {
    enabled: Boolean(doc),
  })
  const currentUserOfficialRole: OfficialSignatoryRole | null = ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(
    user.role as OfficialSignatoryRole,
  )
    ? (user.role as OfficialSignatoryRole)
    : null
  const isCurrentOfficeSignatoryDetected = Boolean(
    currentUserOfficialRole &&
      (detectedSignatories.some((d) => d.role === currentUserOfficialRole) ||
        officialSignatories.some((s) => s.role === currentUserOfficialRole)),
  )
  const [loadingDoc, setLoadingDoc] = useState(() => !doc && Boolean(id))

  useEffect(() => {
    if (!id) return
    let active = true
    void api
      .refreshDocumentById(id)
      .catch(() => null)
      .finally(() => {
        if (active) setLoadingDoc(false)
      })
    return () => {
      active = false
    }
  }, [id, user.id])

  // Sub-dialog states
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false)
  const [isSignatureOpen, setIsSignatureOpen] = useState(false)
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | undefined>()
  const [isResubmitOpen, setIsResubmitOpen] = useState(false)
  const [isCheckOpen, setIsCheckOpen] = useState(false)
  const [isReviewOpen, setIsReviewOpen] = useState(false)
  const [isApproveDialogOpen, setIsApproveDialogOpen] = useState(false)
  const [isDeferDialogOpen, setIsDeferDialogOpen] = useState(false)
  const [isExternalOpen, setIsExternalOpen] = useState(false)
  const [isExternalReturnOpen, setIsExternalReturnOpen] = useState(false)
  const [isReleaseOpen, setIsReleaseOpen] = useState(false)

  // Resubmit form state
  const [resubmitTitle, setResubmitTitle] = useState('')
  const [resubmitDesc, setResubmitDesc] = useState('')
  const [resubmitCustomType, setResubmitCustomType] = useState('')
  const [resubmitDocumentNumber, setResubmitDocumentNumber] = useState('')
  const [resubmitNote, setResubmitNote] = useState('')
  const [resubmitFiles, setResubmitFiles] = useState<{ name: string; sizeKb: number; fileObj?: File }[]>([])
  const [resubmitBusy, setResubmitBusy] = useState(false)
  const [resubmitErrors, setResubmitErrors] = useState<{ title?: string; general?: string; customType?: string; description?: string; documentNumber?: string }>({})

  // Secretary Content Verification form state (REQ-REQT-4, REQ-REQT-5)
  const [checkDecision, setCheckDecision] = useState<'complete' | 'return' | 'reject'>('complete')
  const [flaggedReqIds, setFlaggedReqIds] = useState<string[]>([])
  const [checkSignatureMethod, setCheckSignatureMethod] = useState<'wet' | 'electronic'>('electronic')
  const [checkReasons, setCheckReasons] = useState('')
  const [checkBusy, setCheckBusy] = useState(false)
  const [checkErrors, setCheckErrors] = useState<{ reasons?: string; signature?: string }>({})

  // Review Office form state
  const [reviewKind, setReviewKind] = useState<ReviewKind>('endorse')
  const [reviewTargetOffice, setReviewTargetOffice] = useState<OfficeId>('vcaf')
  const [reviewSignatureMethod, setReviewSignatureMethod] = useState<'wet' | 'electronic'>('wet')
  const [reviewRemarks, setReviewRemarks] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewErrors, setReviewErrors] = useState<{ remarks?: string; signature?: string }>({})

  // Dedicated Approve & Defer dialog states (Department Chairperson, College Dean, OVCAF, OVCSAS)
  const [approveTargetOffice, setApproveTargetOffice] = useState<OfficeId | ''>('')
  const [approveSignatureMethod, setApproveSignatureMethod] = useState<'wet' | 'electronic'>('wet')
  const [approveRemarks, setApproveRemarks] = useState('')
  const [approveBusy, setApproveBusy] = useState(false)
  const [approveErrors, setApproveErrors] = useState<{ signature?: string }>({})
  const [deferReason, setDeferReason] = useState('')
  const [deferBusy, setDeferBusy] = useState(false)
  const [deferError, setDeferError] = useState('')
  const [reopenBusy, setReopenBusy] = useState(false)

  // External Office form state (Record transfer to HRMO, Registrar, Budget, etc.)
  const [externalOffice, setExternalOffice] = useState<ExternalOfficeId>(db.externalOffices[0]?.id ?? 'hrmo')
  const [externalTransferDate, setExternalTransferDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [externalHandedBy, setExternalHandedBy] = useState(user.name)
  const [externalReference, setExternalReference] = useState('')
  const [externalRemarks, setExternalRemarks] = useState('')
  const [externalBusy, setExternalBusy] = useState(false)
  const [externalErrors, setExternalErrors] = useState<{ handedBy?: string }>({})

  // External Return form state (Record return date, outcome, notes)
  const [extReturnDate, setExtReturnDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [extReturnOutcome, setExtReturnOutcome] = useState<ExternalReturnOutcome>('signed')
  const [extReturnRemarks, setExtReturnRemarks] = useState('')
  const [extReturnBusy, setExtReturnBusy] = useState(false)

  // Release form state (REQ-REL-2, REQ-REL-4)
  const [releaseReceivedBy, setReleaseReceivedBy] = useState('')
  const [releaseSignedFile, setReleaseSignedFile] = useState<{ name: string; sizeKb: number; fileObj?: File } | null>(null)
  const [releaseBusy, setReleaseBusy] = useState(false)
  const [releaseErrors, setReleaseErrors] = useState<{ receivedBy?: string }>({})

  // Folder state
  const [isMoveFolderOpen, setIsMoveFolderOpen] = useState(false)
  const [targetFolderId, setTargetFolderId] = useState(doc?.folderId ?? '')
  const [moveFolderBusy, setMoveFolderBusy] = useState(false)

  // Incoming secure-token verification
  const [dismissedAttachmentLinkKey, setDismissedAttachmentLinkKey] = useState<string | null>(null)
  const secureTokenParam = searchParams.get('token')
  const attachmentParam = searchParams.get('attachment')

  const tokenVerification = useMemo(() => {
    if (!secureTokenParam || !doc) return null
    return verifyNonPublicSecureToken(secureTokenParam, doc.id, user, doc)
  }, [secureTokenParam, doc, user])

  // Auto-open the targeted attachment when arriving via a valid Non-Public Link (?token=...&attachment=...)
  const linkedAttachment = useMemo(() => {
    if (!doc) return null
    if (secureTokenParam && tokenVerification && !tokenVerification.valid) return null
    const targetId = attachmentParam || tokenVerification?.attachmentId
    if (!targetId) return null
    const matched = doc.attachments.find((a) => String(a.id) === String(targetId))
    return matched ? { key: `${doc.id}:${matched.id}`, id: matched.id } : null
  }, [doc, secureTokenParam, attachmentParam, tokenVerification])

  const autoOpenLinkedAttachment = Boolean(
    linkedAttachment && dismissedAttachmentLinkKey !== linkedAttachment.key,
  )
  const previewModalOpen = isPreviewModalOpen || autoOpenLinkedAttachment
  const activePreviewAttachmentId = isPreviewModalOpen ? previewAttachmentId : linkedAttachment?.id

  if (!doc) {
    if (loadingDoc) {
      return (
        <Card className="mx-auto mt-8 max-w-lg p-8 text-center">
          <p className="text-sm font-medium text-ink-600">Loading document details…</p>
        </Card>
      )
    }
    return (
      <Card className="mx-auto mt-8 max-w-lg p-8 text-center">
        <AlertCircle className="mx-auto size-10 text-danger-500" />
        <h2 className="mt-4 text-lg font-bold text-ink-900">Document Not Found</h2>
        <p className="mt-2 text-sm text-ink-600">
          This document could not be found or has been deleted.
        </p>
        <div className="mt-6">
          <ButtonLink to="/app" variant="secondary">
            Return to Dashboard
          </ButtonLink>
        </div>
      </Card>
    )
  }

  const access = checkDocumentAccess(user, doc)
  if (!access.permitted) {
    return (
      <Card className="mx-auto mt-8 max-w-lg p-8 text-center ring-1 ring-danger-200">
        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-danger-50 text-danger-600 ring-1 ring-danger-100">
          <ShieldAlert className="size-8" />
        </div>
        <h2 className="mt-4 text-lg font-bold text-ink-950">Document Access Restricted</h2>
        <p className="mt-2 text-xs leading-relaxed text-ink-600">
          {access.reason}
        </p>
        <div className="mt-5 rounded-xl bg-ink-50 p-3.5 text-left text-xs text-ink-700 ring-1 ring-inset ring-ink-100">
          <span className="font-semibold block text-ink-900 mb-1">Permitted Stakeholders:</span>
          <ul className="list-disc pl-4 space-y-1 text-2xs text-ink-600">
            <li>Original Document Requester / Owner</li>
            <li>Designated Reviewing Offices in the active workflow</li>
            <li>College Secretary & Institutional Records Officers</li>
          </ul>
        </div>
        <div className="mt-6 flex justify-center gap-3">
          <ButtonLink to="/app/my-documents" variant="secondary">
            View Permitted Documents
          </ButtonLink>
          <ButtonLink to="/app" variant="primary">
            Dashboard
          </ButtonLink>
        </div>
      </Card>
    )
  }

  const docType = typeOf(db, doc)
  const isCustom = isCustomDocumentType(doc.typeId)
  const requester = userById(db, doc.requesterId)
  const delayed = isDelayed(db, doc)
  const isDocRequester = doc.requesterId === user.id
  const isReqUser = isRequester(user.role) || isDocRequester
  const userAudience: 'requester' | 'staff' = isDocRequester ? 'requester' : isReqUser ? 'requester' : 'staff'
  const message = requesterMessage(doc, delayed, db)

  // Estimated turnaround target date based on standard SLA days
  const estimatedCompletionDate =
    docType && doc.submittedAt
      ? new Date(
          new Date(doc.submittedAt).getTime() + (docType.processingDays[1] || 5) * 24 * 60 * 60 * 1000,
        ).toISOString()
      : null

  // Action authorizations
  const canResubmit = isDocRequester && (doc.status === 'returned' || doc.status === 'deferred')
  const canSecretaryCheck = user.role === 'secretary' && doc.status === 'submitted'
  const currentStep = doc.route[doc.routeIndex]
  const userOffice = ROLE_OFFICE[user.role]

  const allowedReviewOpts =
    userOffice && !isDocRequester ? reviewOptions(db, doc, userOffice) : []
  const isReviewerForDoc = allowedReviewOpts.length > 0
  const isApproveDeferRole = APPROVE_DEFER_ROLES.includes(user.role)
  const canApproveDefer = isReviewerForDoc && isApproveDeferRole
  const canResumeDeferred =
    doc.status === 'deferred' && (user.role === 'secretary' || user.role === 'dean')

  const nextRouteStep = doc.route[doc.routeIndex + 1]
  const automaticNextOffice: OfficeId =
    user.role === 'chairperson'
      ? nextRouteStep && nextRouteStep.stage === 'review'
        ? nextRouteStep.office
        : doc.origin === 'IDS'
        ? 'ids_principal'
        : 'dean'
      : 'secretary'
  const resolvedApproveNextOffice: OfficeId =
    (user.role === 'dean' || user.role === 'vcaf' || user.role === 'ovcsas') && approveTargetOffice
      ? approveTargetOffice
      : automaticNextOffice

  const canSecretaryFinalize =
    user.role === 'secretary' &&
    doc.status === 'with_office' &&
    currentStep?.stage === 'final'

  const canSecretaryRecordExternalReturn =
    user.role === 'secretary' && doc.status === 'with_external'

  const canSecretaryRelease = user.role === 'secretary' && doc.status === 'ready'
  const canSign = canSignDocument(user, doc)
  const signatures = doc.signatures ?? []

  const canOrganizeFolder =
    isDocRequester ||
    user.role === 'secretary' ||
    user.role === 'dean' ||
    user.role === 'chairperson' ||
    user.role === 'ids_principal'

  const currentFolder = (db.folders || []).find((f) => f.id === doc.folderId)

  const handleMoveFolder = async (e: FormEvent) => {
    e.preventDefault()
    setMoveFolderBusy(true)
    try {
      await api.moveDocumentToFolder(user, doc.id, targetFolderId || null)
      toast.success(
        'Folder Assignment Saved',
        targetFolderId
          ? 'Document successfully organized into the selected folder.'
          : 'Document moved to root repository (unassigned).',
      )
      setIsMoveFolderOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update folder assignment.'
      toast.error('Update Failed', msg)
    } finally {
      setMoveFolderBusy(false)
    }
  }

  const currentAttachments = doc.attachments.filter((a) => a.revision === doc.revision)

  // --- Handlers ---

  const handleOpenResubmit = () => {
    if (!canResubmit) return
    setResubmitTitle(doc.title)
    setResubmitDesc(doc.description)
    setResubmitCustomType(doc.customTypeName ?? '')
    setResubmitDocumentNumber(doc.documentNumber ?? '')
    setResubmitNote('')
    setResubmitFiles([])
    setResubmitErrors({})
    setIsResubmitOpen(true)
  }

  const handleOpenCheck = () => {
    setCheckDecision('complete')
    setFlaggedReqIds([])
    setCheckSignatureMethod(user.signatureImage || isCurrentOfficeSignatoryDetected ? 'electronic' : 'wet')
    setCheckReasons('')
    setCheckErrors({})
    setIsCheckOpen(true)
  }

  const handleOpenReview = (initialKind?: ReviewKind) => {
    const defaultKind =
      initialKind && allowedReviewOpts.some((o) => o.kind === initialKind)
        ? initialKind
        : allowedReviewOpts[0]?.kind ?? 'endorse'
    const higherOpt = allowedReviewOpts.find((o) => o.kind === 'endorse_higher')
    setReviewKind(defaultKind)
    setReviewTargetOffice(
      higherOpt?.next && ['vcaf', 'ovcsas', 'ovcaa'].includes(higherOpt.next) ? higherOpt.next : 'vcaf',
    )
    setReviewSignatureMethod(user.signatureImage || isCurrentOfficeSignatoryDetected ? 'electronic' : 'wet')
    setReviewRemarks('')
    setReviewErrors({})
    setIsReviewOpen(true)
  }

  const handleOpenApprove = () => {
    if (!canApproveDefer) return
    setApproveTargetOffice('')
    setApproveSignatureMethod(user.signatureImage || isCurrentOfficeSignatoryDetected ? 'electronic' : 'wet')
    setApproveRemarks('')
    setApproveErrors({})
    setIsApproveDialogOpen(true)
  }

  const handleOpenDefer = () => {
    if (!canApproveDefer) return
    setDeferReason('')
    setDeferError('')
    setIsDeferDialogOpen(true)
  }

  const handleApproveSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canApproveDefer || approveBusy) return
    setApproveErrors({})
    if (approveSignatureMethod === 'electronic' && !user.signatureImage) {
      setApproveErrors({ signature: 'Please upload your e-signature above or switch to Wet Signature.' })
      toast.error('E-Signature Required', 'Upload your electronic signature before approving with e-signature.')
      return
    }
    setApproveBusy(true)
    try {
      const explicitTarget =
        (user.role === 'dean' || user.role === 'vcaf' || user.role === 'ovcsas') && approveTargetOffice
          ? approveTargetOffice
          : undefined
      await api.recordReview(user, doc.id, {
        kind: 'approve',
        remarks: approveRemarks.trim(),
        targetOffice: explicitTarget,
        signatureMethod: approveSignatureMethod,
        signatureImage: approveSignatureMethod === 'electronic' ? user.signatureImage : undefined,
      })
      toast.success(
        'Document Approved',
        `Your approval has been recorded and the document was routed to ${OFFICE_LABEL[resolvedApproveNextOffice]}.`,
      )
      setIsApproveDialogOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to approve this document.'
      toast.error('Approval Failed', msg)
    } finally {
      setApproveBusy(false)
    }
  }

  const handleDeferSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canApproveDefer || deferBusy) return
    const cleanReason = deferReason.trim()
    if (!cleanReason) {
      setDeferError('Please enter a reason for deferring this document.')
      toast.error('Defer Reason Required', 'Enter a reason before deferring this document.')
      return
    }
    setDeferError('')
    setDeferBusy(true)
    try {
      await api.recordReview(user, doc.id, {
        kind: 'defer',
        remarks: cleanReason,
      })
      toast.success(
        'Document Deferred',
        'The document status was updated to Deferred and the previous handler and requester were notified.',
      )
      setIsDeferDialogOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to defer this document.'
      toast.error('Defer Failed', msg)
    } finally {
      setDeferBusy(false)
    }
  }

  const handleResumeDeferred = async () => {
    if (!canResumeDeferred || reopenBusy) return
    setReopenBusy(true)
    try {
      await api.reopenDocument(user, doc.id, {
        reason: `Deferred document resumed for review by ${user.name}.`,
      })
      toast.success(
        'Deferred Document Resumed',
        'The document has been returned to active review.',
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to resume this deferred document.'
      toast.error('Resume Failed', msg)
    } finally {
      setReopenBusy(false)
    }
  }

  const handleOpenRelease = () => {
    setReleaseReceivedBy(requester?.name ?? '')
    setReleaseSignedFile(null)
    setReleaseErrors({})
    setIsReleaseOpen(true)
  }

  const handleResubmitFileChosen = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    const file = fileList[0]
    const sizeKb = Math.round(file.size / 1024)
    const ext = `.${file.name.split('.').pop()?.toLowerCase()}`
    if (!ACCEPTED_EXT.includes(ext)) {
      toast.error('Unsupported File Type', 'Please attach a PDF, JPG, or PNG file.')
      return
    }
    if (sizeKb > MAX_FILE_MB * 1024) {
      toast.error('File Too Large', `Please upload a file smaller than ${MAX_FILE_MB} MB.`)
      return
    }
    setResubmitFiles((prev) => [...prev, { name: file.name, sizeKb, fileObj: file }])
    setResubmitErrors((prev) => ({ ...prev, general: undefined }))
    e.target.value = ''
  }

  const handleSignedFileChosen = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    const file = fileList[0]
    const sizeKb = Math.round(file.size / 1024)
    const ext = `.${file.name.split('.').pop()?.toLowerCase()}`
    if (!ACCEPTED_EXT.includes(ext)) {
      toast.error('Unsupported File Type', 'Please attach a PDF, JPG, or PNG scan of the signed document.')
      return
    }
    if (sizeKb > MAX_FILE_MB * 1024) {
      toast.error('File Too Large', `Please upload a file smaller than ${MAX_FILE_MB} MB.`)
      return
    }
    setReleaseSignedFile({ name: file.name, sizeKb, fileObj: file })
    e.target.value = ''
  }

  const handleResubmitSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setResubmitErrors({})
    const errs: typeof resubmitErrors = {}
    const numberError = documentNumberError(resubmitDocumentNumber, docType?.documentNumberRequired)
    if (numberError) errs.documentNumber = numberError
    if (!resubmitTitle.trim()) {
      errs.title = 'Please enter a document title.'
    }
    if (resubmitFiles.length === 0 && !resubmitNote.trim()) {
      errs.general = 'Please attach at least one corrected file or explain what you revised.'
    }
    if (isCustom) {
      const typeError = customDocumentTypeError(resubmitCustomType)
      if (typeError) errs.customType = typeError
      if (!resubmitDesc.trim()) errs.description = 'Enter the purpose or description of the custom document.'
    }
    if (Object.keys(errs).length > 0) {
      setResubmitErrors(errs)
      toast.error('Incomplete Resubmission', 'Please resolve the highlighted issues before submitting.')
      return
    }
    setResubmitBusy(true)
    try {
      const payloadFiles: NewFile[] = await Promise.all(resubmitFiles.map(async (f) => ({
        name: f.name,
        sizeKb: f.sizeKb,
        fileUrl: f.fileObj ? await saveUploadedFile(f.fileObj) : undefined,
      })))
      await api.resubmit(user, doc.id, {
        title: resubmitTitle.trim(),
        description: resubmitDesc.trim(),
        customTypeName: isCustom ? resubmitCustomType : undefined,
        documentNumber: resubmitDocumentNumber,
        note: resubmitNote.trim(),
        files: payloadFiles,
      })
      toast.success(
        'Document Resubmitted',
        'Your document has been resubmitted under the same Control Number with a new Revision Number.',
      )
      setIsResubmitOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Resubmission failed.'
      toast.error('Unable to Resubmit', msg)
    } finally {
      setResubmitBusy(false)
    }
  }

  const handleCheckRequirements = async (e: FormEvent) => {
    e.preventDefault()
    setCheckErrors({})
    if (checkDecision === 'return' && !checkReasons.trim()) {
      setCheckErrors({ reasons: 'Please enter the specific reasons for returning this submission.' })
      toast.error('Reason Required', 'Please provide feedback explaining what needs correction.')
      return
    }
    if (checkDecision === 'reject' && !checkReasons.trim()) {
      setCheckErrors({ reasons: 'Please enter the reasons for disapproving/rejecting this submission.' })
      toast.error('Rejection Reason Required', 'Please provide feedback explaining why the document is disapproved.')
      return
    }
    if (checkDecision === 'complete' && checkSignatureMethod === 'electronic' && !user.signatureImage) {
      setCheckErrors({ signature: 'Please upload your e-signature above or switch to Wet Signature.' })
      toast.error('E-Signature Required', 'Upload your electronic signature before verifying with e-signature.')
      return
    }
    setCheckBusy(true)
    try {
      await api.checkRequirements(user, doc.id, {
        decision: checkDecision,
        missing: checkDecision === 'return' ? flaggedReqIds : [],
        reasons: checkReasons,
        signatureMethod: checkDecision === 'complete' ? checkSignatureMethod : undefined,
        signatureImage:
          checkDecision === 'complete' && checkSignatureMethod === 'electronic'
            ? user.signatureImage
            : undefined,
      })
      toast.success(
        checkDecision === 'return'
          ? 'Returned for Content Correction'
          : checkDecision === 'reject'
          ? 'Document Disapproved / Rejected'
          : 'Content Verified & Routed',
        checkDecision === 'return'
          ? 'The submission was returned to the requester with your content verification feedback.'
          : checkDecision === 'reject'
          ? 'The submission has been disapproved and rejected. The requester has been notified.'
          : 'Content verification recorded. The document has been logged and routed automatically.',
      )
      setIsCheckOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Content verification failed.'
      toast.error('Verification Unsuccessful', msg)
    } finally {
      setCheckBusy(false)
    }
  }

  const handleReviewSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setReviewErrors({})
    if (reviewKind === 'return' && !reviewRemarks.trim()) {
      setReviewErrors({ remarks: 'Please enter correction remarks explaining what needs to be changed.' })
      toast.error('Remarks Required', 'Please provide correction feedback before returning.')
      return
    }
    if (reviewKind === 'reject' && !reviewRemarks.trim()) {
      setReviewErrors({ remarks: 'Please state the reason for disapproving/rejecting this document.' })
      toast.error('Reason Required', 'Please provide the disapproval reason.')
      return
    }
    const isPositiveReview = reviewKind === 'approve' || reviewKind === 'endorse' || reviewKind === 'endorse_higher'
    if (isPositiveReview && reviewSignatureMethod === 'electronic' && !user.signatureImage) {
      setReviewErrors({ signature: 'Please upload your e-signature above or switch to Wet Signature.' })
      toast.error('E-Signature Required', 'Upload your electronic signature before approving with e-signature.')
      return
    }
    setReviewBusy(true)
    try {
      await api.recordReview(user, doc.id, {
        kind: reviewKind,
        remarks: reviewRemarks,
        targetOffice: reviewKind === 'endorse_higher' ? reviewTargetOffice : undefined,
        signatureMethod: isPositiveReview ? reviewSignatureMethod : undefined,
        signatureImage: isPositiveReview && reviewSignatureMethod === 'electronic' ? user.signatureImage : undefined,
      })
      toast.success(
        reviewKind === 'return'
          ? 'Document Returned for Correction'
          : reviewKind === 'reject'
          ? 'Document Disapproved / Rejected'
          : reviewKind === 'approve'
          ? 'Document Approved'
          : 'Document Endorsed',
        reviewKind === 'return'
          ? 'The requester was notified with your correction remarks.'
          : reviewKind === 'reject'
          ? 'The document has been officially disapproved. The requester was notified.'
          : 'Your decision has been recorded and the document routed accordingly.',
      )
      setIsReviewOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Review action failed.'
      toast.error('Action Failed', msg)
    } finally {
      setReviewBusy(false)
    }
  }

  const handleSendExternal = async (e: FormEvent) => {
    e.preventDefault()
    setExternalErrors({})
    if (!externalHandedBy.trim()) {
      setExternalErrors({ handedBy: 'Please specify the name of the person who handed over the document.' })
      toast.error('Hand-off Person Required', 'Please state who is delivering the document.')
      return
    }
    setExternalBusy(true)
    try {
      await api.sendToExternal(user, doc.id, {
        office: externalOffice,
        transferDate: externalTransferDate,
        handedBy: externalHandedBy,
        referenceNumber: externalReference,
        remarks: externalRemarks,
      })
      toast.success('Office Transfer Recorded', `Document recorded as sent to ${externalOfficeLabel(externalOffice, db)}.`)
      setIsExternalOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Transfer failed.'
      toast.error('Transfer Failed', msg)
    } finally {
      setExternalBusy(false)
    }
  }

  const handleExternalReturn = async (e: FormEvent) => {
    e.preventDefault()
    setExtReturnBusy(true)
    try {
      await api.recordExternalReturn(user, doc.id, {
        returnDate: extReturnDate,
        outcome: extReturnOutcome,
        remarks: extReturnRemarks,
      })
      toast.success('Return Recorded', 'Document return recorded. It is now back with the College Secretary.')
      setIsExternalReturnOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Return failed.'
      toast.error('Return Failed', msg)
    } finally {
      setExtReturnBusy(false)
    }
  }

  const handleMarkReady = async () => {
    try {
      const secretaryAlreadySigned = officialSignatories.some(
        (s) => s.role === 'secretary' && s.status === 'signed',
      )
      await api.markReady(
        user,
        doc.id,
        !secretaryAlreadySigned && user.signatureImage
          ? { signatureMethod: 'electronic', signatureImage: user.signatureImage }
          : undefined,
      )
      toast.success(
        'Marked Ready for Release',
        'Requester has been notified that their signed document is ready for collection.',
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Action failed.'
      toast.error('Action Failed', msg)
    }
  }

  const handleReleaseSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setReleaseErrors({})
    if (!releaseReceivedBy.trim()) {
      setReleaseErrors({ receivedBy: 'Please enter the name of the person who received the document.' })
      toast.error('Recipient Name Required', 'Please enter who collected the document.')
      return
    }
    setReleaseBusy(true)
    try {
      await api.recordRelease(user, doc.id, {
        receivedBy: releaseReceivedBy,
        signedFile: releaseSignedFile?.fileObj
          ? { name: releaseSignedFile.name, sizeKb: releaseSignedFile.sizeKb, fileUrl: await saveUploadedFile(releaseSignedFile.fileObj) }
          : undefined,
      })
      toast.success('Document Released & Archived', 'Document release recorded and moved to the read-only archive.')
      setIsReleaseOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Release failed.'
      toast.error('Release Failed', msg)
    } finally {
      setReleaseBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Top back navigation & security actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            if (isRequester(user.role)) {
              navigate('/app/my-documents')
            } else if (searchParams.get('submitted') === 'true') {
              navigate(user.role === 'secretary' ? '/app/documents' : '/app/my-documents')
            } else {
              navigate(-1)
            }
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden /> Back to Documents
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {isDocRequester && isRequester(user.role) && doc.status === 'released' && (
            <ButtonLink size="sm" variant="secondary" icon={MessageSquare} to={`/app/service-feedback?document=${encodeURIComponent(doc.id)}`}>
              {feedbackForDocument(db, user.id, doc.id) ? 'View evaluation receipt' : 'Evaluate this service'}
            </ButtonLink>
          )}
          <span className="text-xs text-ink-500 font-mono">Control Ref: {controlNumber(doc)}</span>
        </div>
      </div>

      {/* Non-Public Link Token Verification Notice */}
      {tokenVerification && !tokenVerification.valid && (
        <Callout tone="danger" icon={ShieldAlert} title="Non-Public Link Expired or Invalid">
          <p className="text-xs leading-relaxed">
            {tokenVerification.reason} Because your signed-in account has direct access to this record, you can continue viewing it below or generate a fresh link.
          </p>
          <div className="mt-2.5">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const next = new URLSearchParams(searchParams)
                next.delete('token')
                next.delete('expires')
                next.delete('attachment')
                setSearchParams(next, { replace: true })
              }}
            >
              Dismiss Expired Link Notice
            </Button>
          </div>
        </Callout>
      )}

      {/* Submission Confirmation Banner (REQ-SUB-5, REQ-SUB-6, REQ-REC-1, REQ-REC-2) */}
      {!isStudent && searchParams.get('submitted') === 'true' && (
        <div className="rounded-2xl border-2 border-success-200 bg-gradient-to-r from-success-50/90 to-emerald-50/50 p-5 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-success-600 text-white shadow-xs">
                <CheckCircle2 className="size-6" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-extrabold text-success-950">
                    Request Submission Confirmed
                  </h3>
                  <Badge tone="success" dot={false}>Saved & Active</Badge>
                  <Badge tone="brand" dot={false}>Status: Submitted</Badge>
                </div>
                <p className="text-xs text-ink-700 leading-relaxed">
                  Your document request was successfully recorded under unique Control Number{' '}
                  <strong className="font-mono text-success-900 bg-white/80 px-1.5 py-0.5 rounded border border-success-200">
                    {controlNumber(doc)}
                  </strong>
                  . Origin has been established as <strong>{doc.origin}</strong> from your account affiliation, and timestamp{' '}
                  <strong>{formatDateTime(doc.submittedAt)}</strong> has been officially sealed.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Requester Progress Detail View for Own Requests */}
      {isDocRequester && (
        <div className="space-y-4">
          {/* Prominent Return Reasons Card for Returned Requests */}
          {doc.status === 'returned' && (
            <div className="rounded-2xl border-2 border-danger-300 bg-danger-50/90 p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-danger-600 text-white shadow-xs">
                    <AlertCircle className="size-6" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-extrabold text-danger-950">
                        Action Needed: Document Returned for Revision
                      </h3>
                      <Badge tone="danger" dot={false}>Unlocked for Resubmission</Badge>
                    </div>
                    <p className="text-xs text-danger-900 leading-relaxed">
                      Your document was returned by{' '}
                      <strong>{doc.returnInfo?.office ?? 'the reviewing authority'}</strong>
                      {doc.returnInfo?.by ? ` (${doc.returnInfo.by})` : ''} on{' '}
                      <strong>{doc.returnInfo?.at ? formatDateTime(doc.returnInfo.at) : 'recently'}</strong>.
                      Please review the correction details below, make required revisions, and resubmit.
                    </p>
                  </div>
                </div>

                <Button
                  size="md"
                  variant="primary"
                  icon={RotateCcw}
                  onClick={handleOpenResubmit}
                  className="shadow-sm shrink-0"
                >
                  Fix Details & Resubmit Request
                </Button>
              </div>

              {/* Specific Return Remarks Box */}
              <div className="mt-4 rounded-xl bg-white p-4 ring-1 ring-danger-200 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-danger-800">
                  <span>Official Return Remarks / Instructions:</span>
                </div>
                <p className="text-sm font-semibold text-ink-950 whitespace-pre-wrap">
                  {doc.returnInfo?.reasons || 'Please update your attached forms and address reviewer comments.'}
                </p>

                {doc.returnInfo?.missing && doc.returnInfo.missing.length > 0 && (
                  <div className="pt-2 border-t border-danger-100">
                    <p className="text-xs font-bold text-danger-900 mb-1">Flagged Incomplete or Missing Forms:</p>
                    <ul className="list-disc list-inside space-y-0.5 text-xs text-danger-800 font-medium">
                      {doc.returnInfo.missing.map((mid) => (
                        <li key={mid}>
                          {docType?.requirements.find((r) => r.id === mid)?.label ?? mid}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Permitted Stage and Complete Timestamps Overview Card */}
          <div className="rounded-2xl border border-brand-200 bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="flex size-7 items-center justify-center rounded-lg bg-brand-100 text-brand-700 font-bold text-xs">
                  ✓
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ink-950">
                    Requester Progress & Routing Status
                  </h3>
                  <p className="text-2xs text-ink-500">
                    Verified stage, holding office, and sealed timestamps for your request
                  </p>
                </div>
              </div>
              <StatusBadge doc={doc} audience="requester" db={db} />
            </div>

            {/* Timestamps Grid */}
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <div className="rounded-xl bg-ink-50/70 p-3 border border-ink-100">
                <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Submitted Timestamp</span>
                <span className="mt-0.5 font-bold text-ink-900 block font-mono text-2xs">{formatDateTime(doc.submittedAt)}</span>
                <span className="text-3xs text-ink-500">Official sealed timestamp</span>
              </div>
              <div className="rounded-xl bg-ink-50/70 p-3 border border-ink-100">
                <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Holding Office Arrival</span>
                <span className="mt-0.5 font-bold text-ink-900 block font-mono text-2xs">
                  {doc.officeSince ? formatDateTime(doc.officeSince) : formatDateTime(doc.submittedAt)}
                </span>
                <span className="text-3xs text-ink-500">Waiting {plural(daysWaiting(doc), 'day')}</span>
              </div>
              <div className="rounded-xl bg-ink-50/70 p-3 border border-ink-100">
                <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Estimated Completion</span>
                <span className="mt-0.5 font-bold text-brand-900 block text-2xs">
                  {estimatedCompletionDate ? formatDate(estimatedCompletionDate) : '3–5 working days'}
                </span>
                <span className="text-3xs text-brand-700">Standard institutional SLA</span>
              </div>
              <div className="rounded-xl bg-ink-50/70 p-3 border border-ink-100">
                <span className="block text-2xs font-semibold uppercase tracking-wider text-ink-500">Permitted Stage</span>
                <span className="mt-0.5 font-bold text-ink-900 block truncate text-2xs">
                  {currentStep?.label ?? locationLabel(doc, db)}
                </span>
                <span className="text-3xs text-ink-500">Stage {doc.routeIndex + 1} of {doc.route.length}</span>
              </div>
            </div>

            {/* Permitted Stages Progress Stepper */}
            <div className="mt-4 pt-3 border-t border-ink-100">
              <span className="block text-2xs font-bold uppercase tracking-wider text-ink-500 mb-2">
                Official Routing Stages ({doc.origin} Path):
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2">
                {doc.route.map((step, idx) => {
                  const isPast = idx < doc.routeIndex
                  const isCurrent = idx === doc.routeIndex
                  const isReturnedStep = doc.status === 'returned' && isCurrent
                  const isDeferredStep = doc.status === 'deferred' && isCurrent
                  const isDone = doc.status === 'released' || (doc.status === 'ready' && idx === doc.route.length - 1)

                  return (
                    <div
                      key={idx}
                      className={`rounded-lg p-2.5 text-xs transition-all border ${
                        isDone || isPast
                          ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                          : isReturnedStep
                          ? 'border-danger-300 bg-danger-50/70 text-danger-900 ring-2 ring-danger-200'
                          : isDeferredStep
                          ? 'border-warning-300 bg-warning-50/70 text-warning-900 ring-2 ring-warning-200'
                          : isCurrent
                          ? 'border-brand-300 bg-brand-50/70 text-brand-950 ring-2 ring-brand-200'
                          : 'border-ink-200 bg-ink-50/50 text-ink-500'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-bold text-2xs">
                        <span className={`flex size-4 items-center justify-center rounded-full text-3xs ${
                          isDone || isPast ? 'bg-emerald-600 text-white' : isDeferredStep ? 'bg-warning-600 text-white' : isCurrent ? 'bg-brand-600 text-white' : 'bg-ink-200 text-ink-700'
                        }`}>
                          {isDone || isPast ? '✓' : idx + 1}
                        </span>
                        <span className="truncate">{step.label ?? OFFICE_LABEL[step.office]}</span>
                      </div>
                      <p className="mt-1 text-3xs truncate">
                        {isDone || isPast ? 'Completed' : isReturnedStep ? 'Returned for Revision' : isDeferredStep ? 'Deferred' : isCurrent ? 'Active Stage' : 'Upcoming'}
                      </p>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Document Summary Card */}
      <Card className="overflow-hidden">
        <div className="border-b border-ink-100 bg-brand-50/50 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="brand" dot={false} className="max-w-full">
                  <span className="whitespace-normal wrap-anywhere">{docType?.name}</span>
                </Badge>
                <Badge tone="neutral" dot={false}>
                  {revisionLabel(doc.revision)}
                </Badge>
                {doc.encodedBySecretary && (
                  <Badge tone="brand" dot={false}>
                    Encoded by Secretary (Walk-in)
                  </Badge>
                )}
                {doc.archived && (
                  <Badge tone="neutral" dot={false}>
                    Archived (Read-Only)
                  </Badge>
                )}
                {!isStudent && isReqUser && doc.requesterId === user.id && doc.status !== 'returned' && doc.status !== 'deferred' && doc.status !== 'rejected' && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-ink-100 px-2.5 py-0.5 text-xs font-semibold text-ink-800 ring-1 ring-inset ring-ink-200">
                    <Lock className="size-3 text-ink-600" aria-hidden />
                    Locked during routing
                  </span>
                )}
                {isReqUser && doc.requesterId === user.id && doc.status === 'returned' && (
                  <Badge tone="danger" dot={false} className="gap-1 font-bold">
                    <RotateCcw className="size-3" aria-hidden />
                    Unlocked for Revision
                  </Badge>
                )}
                {doc.status === 'deferred' && (
                  <Badge tone="warning" dot={false} className="gap-1 font-bold">
                    <Clock className="size-3" aria-hidden />
                    Deferred
                  </Badge>
                )}
                {doc.status === 'rejected' && (
                  <Badge tone="danger" dot={false} className="gap-1 font-bold">
                    <AlertCircle className="size-3" aria-hidden />
                    Disapproved / Closed
                  </Badge>
                )}
              </div>

              <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-brand-900 sm:text-3xl">
                {doc.title}
              </h1>

              {doc.description && (
                <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-ink-700">{doc.description}</p>
              )}
            </div>

            {/* Status indicators */}
            <div className="flex flex-col items-end gap-2">
              <StatusBadge doc={doc} audience={userAudience} db={db} />
              {delayed && <DelayedBadge audience={userAudience} />}
              <WaitingTime doc={doc} />
            </div>
          </div>
        </div>

        {/* Human-Centered Guidance Callout */}
        <div className="p-6 empty:hidden">
          {(!isStudent || doc.status !== 'submitted') && <Callout
            tone={
              doc.status === 'returned' || doc.status === 'rejected'
                ? 'danger'
                : doc.status === 'deferred'
                ? 'warning'
                : doc.status === 'ready'
                ? 'success'
                : delayed
                ? 'warning'
                : 'brand'
            }
            defaultOpen={doc.status === 'returned' || doc.status === 'rejected' || doc.status === 'deferred'}
            title={message.title}
          >
            <p>{message.body}</p>

            {/* Specific deferred info details */}
            {doc.status === 'deferred' && doc.deferInfo && (
              <div className="mt-3 rounded-lg bg-white p-4 ring-1 ring-warning-300 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning-100 pb-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-warning-800 flex items-center gap-1.5">
                    <Clock className="size-3.5 text-warning-700" aria-hidden />
                    Deferred by {doc.deferInfo.office}
                  </p>
                  <span className="text-2xs font-semibold text-ink-500">
                    Recorded {formatDateTime(doc.deferInfo.at)} by {doc.deferInfo.by}
                  </span>
                </div>
                <div className="mt-2.5">
                  <p className="text-xs font-bold text-ink-800">Reason for Deferral:</p>
                  <p className="mt-1 text-sm font-medium text-ink-950 whitespace-pre-wrap">{doc.deferInfo.reasons}</p>
                </div>
              </div>
            )}

            {/* Specific return info details (REQ-MON-3) */}
            {doc.status === 'returned' && doc.returnInfo && (
              <div className="mt-3 rounded-lg bg-white p-3.5 ring-1 ring-danger-200">
                <p className="text-xs font-bold uppercase tracking-wider text-danger-700">
                  Comments from {doc.returnInfo.office} ({doc.returnInfo.by})
                </p>
                <p className="mt-1 text-sm font-medium text-ink-900">{doc.returnInfo.reasons}</p>
                {doc.returnInfo.missing.length > 0 && (
                  <div className="mt-2 text-xs text-danger-800">
                    <span className="font-semibold">Flagged forms/attachments: </span>
                    {doc.returnInfo.missing
                      .map((mid) => docType?.requirements.find((r) => r.id === mid)?.label ?? mid)
                      .join(', ')}
                  </div>
                )}
              </div>
            )}

            {/* Specific rejection info details */}
            {doc.status === 'rejected' && doc.rejectionInfo && (
              <div className="mt-3 rounded-lg bg-white p-4 ring-2 ring-danger-300 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger-100 pb-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-danger-700 flex items-center gap-1.5">
                    <AlertCircle className="size-3.5 text-danger-600" />
                    Official Disapproval from {doc.rejectionInfo.office}
                  </p>
                  <span className="text-2xs font-semibold text-ink-500">
                    Recorded {formatDateTime(doc.rejectionInfo.at)} by {doc.rejectionInfo.by}
                  </span>
                </div>
                <div className="mt-2.5">
                  <p className="text-xs font-bold text-ink-800">Reason for Rejection / Disapproval:</p>
                  <p className="mt-1 text-sm font-medium text-ink-950 whitespace-pre-wrap">{doc.rejectionInfo.reasons}</p>
                </div>
                <div className="mt-3 rounded-md bg-danger-50 px-3 py-2 text-2xs text-danger-800 border border-danger-200">
                  <strong>Notice:</strong> This document request has been closed and disapproved. Unlike returned requests, rejected documents cannot be resubmitted. If you have questions or require reconsideration, please visit the {doc.rejectionInfo.office} or the College Secretary in person.
                </div>
              </div>
            )}
          </Callout>}

          {/* Strict Edit Lock Notice for Requesters (REQ-SUB-LOCK) */}
          {!isStudent && isReqUser && doc.requesterId === user.id && doc.status !== 'returned' && doc.status !== 'deferred' && doc.status !== 'rejected' && (
            <div className="mt-4 flex items-start gap-3 rounded-xl border border-ink-200 bg-ink-50/80 p-4 shadow-2xs">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-200 text-ink-800">
                <Lock className="size-4.5 text-ink-700" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-bold text-ink-950">Submission Locked from Editing</h4>
                  <span className="inline-flex items-center gap-1 rounded-md bg-ink-200 px-2 py-0.5 text-2xs font-bold uppercase tracking-wider text-ink-800">
                    Read-Only In Routing
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-ink-600">
                  Documents in routing cannot be edited or altered. Modifications, replacement of attachments, and resubmissions are strictly permitted only if a reviewing office returns the document for revision.
                </p>
              </div>
            </div>
          )}

          {/* External Office Transfer Status Card (REQ-EXT-1, REQ-EXT-2, REQ-EXT-3) */}
          {doc.status === 'with_external' && (
            <div className="mt-4 rounded-xl border border-brand-200 bg-brand-50/70 p-4 shadow-2xs">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
                  <Building2 className="size-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-ink-950">
                        Transferred to {doc.externalOffice ? externalOfficeLabel(doc.externalOffice, db) : 'External Office'}
                      </h4>
                      <span className="inline-flex items-center rounded-md bg-brand-100 px-2 py-0.5 text-2xs font-bold text-brand-800 ring-1 ring-inset ring-brand-300">
                        External University Office
                      </span>
                    </div>
                    {doc.externalTransfer?.referenceNumber && (
                      <span className="font-mono text-xs font-semibold text-ink-700 bg-white px-2.5 py-0.5 rounded border border-brand-200">
                        Ref: {doc.externalTransfer.referenceNumber}
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-ink-700">
                    <div>
                      <span className="font-semibold text-ink-500">Transfer Date:</span>{' '}
                      <span className="font-medium text-ink-900">
                        {doc.externalTransfer?.transferDate
                          ? formatDate(doc.externalTransfer.transferDate)
                          : formatDate(doc.officeSince)}
                      </span>
                    </div>
                    <div>
                      <span className="font-semibold text-ink-500">Handed Over By:</span>{' '}
                      <span className="font-medium text-ink-900">{doc.externalTransfer?.handedBy ?? 'College Secretary'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-ink-500">Waiting Time:</span>{' '}
                      <span className="font-medium text-ink-900">{plural(daysWaiting(doc), 'day')}</span>
                    </div>
                  </div>
                  {doc.externalTransfer?.notes && (
                    <div className="mt-2 text-xs text-ink-700 bg-white/80 p-2.5 rounded-lg border border-brand-100">
                      <span className="font-semibold text-ink-800">Transfer Notes: </span>
                      {doc.externalTransfer.notes}
                    </div>
                  )}
                  {canSecretaryRecordExternalReturn && (
                    <div className="mt-3 flex items-center justify-end">
                      <Button
                        size="sm"
                        onClick={() => {
                          setExtReturnDate(new Date().toISOString().slice(0, 10))
                          setExtReturnOutcome('signed')
                          setExtReturnRemarks('')
                          setIsExternalReturnOpen(true)
                        }}
                        icon={CheckCircle2}
                      >
                        Record Return from {doc.externalOffice ? externalOfficeLabel(doc.externalOffice, db) : 'External Office'}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Historical External Transfer Summary (if completed) */}
          {doc.status !== 'with_external' && doc.externalTransfer && doc.externalTransfer.returnedAt && (
            <div className="mt-4 rounded-xl border border-ink-200 bg-ink-50/70 p-3.5 text-xs text-ink-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="size-4 text-brand-600 shrink-0" />
                  <span>
                    <strong>External Office Transfer:</strong> Returned from {doc.externalTransfer.officeName} on{' '}
                    {formatDate(doc.externalTransfer.returnDate ?? doc.externalTransfer.returnedAt)}.
                  </span>
                </div>
                <Badge tone="success">
                  Outcome: {doc.externalTransfer.returnOutcomeLabel ?? 'Completed'}
                </Badge>
              </div>
              {doc.externalTransfer.referenceNumber && (
                <p className="mt-1 pl-6 text-[11px] text-ink-500 font-mono">
                  Reference: {doc.externalTransfer.referenceNumber}
                </p>
              )}
              {doc.externalTransfer.returnNotes && (
                <p className="mt-1 pl-6 text-[11px] text-ink-600">
                  Notes: {doc.externalTransfer.returnNotes}
                </p>
              )}
            </div>
          )}

          {/* Automatic Completeness & Content Verification Status Strip (REQ-REQT-3, REQ-REQT-4) */}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {!isStudent && <div className="flex items-start gap-3 rounded-xl bg-success-50/50 p-3.5 ring-1 ring-inset ring-success-100">
              <FileCheck2 className="mt-0.5 size-4 shrink-0 text-success-600" aria-hidden />
              <div className="text-xs">
                <p className="font-bold text-ink-900">Completeness Check: Passed</p>
                <p className="mt-0.5 text-ink-600">
                  All required forms are attached ({currentAttachments.length} file{currentAttachments.length === 1 ? '' : 's'}).
                </p>
              </div>
            </div>}

            <div className="flex items-start gap-3 rounded-xl bg-ink-50/70 p-3.5 ring-1 ring-inset ring-ink-100">
              <CheckCircle2
                className={`mt-0.5 size-4 shrink-0 ${
                  doc.contentVerification?.result === 'complete'
                    ? 'text-success-600'
                    : doc.contentVerification?.result === 'returned'
                    ? 'text-danger-600'
                    : 'text-brand-600'
                }`}
                aria-hidden
              />
              <div className="text-xs">
                <p className="font-bold text-ink-900">
                  Secretary Verification:{' '}
                  {doc.contentVerification
                    ? doc.contentVerification.result === 'complete'
                      ? 'Verified Complete'
                      : 'Returned for Issues'
                    : 'Pending Verification'}
                </p>
                <p className="mt-0.5 text-ink-600">
                  {doc.contentVerification
                    ? `${doc.contentVerification.verifiedBy} · ${formatDateTime(doc.contentVerification.at)}`
                    : 'Awaiting content check before routing.'}
                </p>
              </div>
            </div>
          </div>

          {/* Detailed Content Verification Record (REQ-REQT-4) */}
          {doc.contentVerification && (
            <div className="mt-3 rounded-xl border border-ink-200 bg-white p-3.5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2
                    className={`size-4 ${
                      doc.contentVerification.result === 'complete' ? 'text-success-600' : 'text-danger-600'
                    }`}
                  />
                  <span className="text-xs font-bold uppercase tracking-wider text-ink-900">
                    Content Verification Record
                  </span>
                </div>
                <Badge
                  tone={doc.contentVerification.result === 'complete' ? 'success' : 'danger'}
                  dot={false}
                >
                  {doc.contentVerification.result === 'complete' ? 'Verified Complete' : 'Returned for Corrections'}
                </Badge>
              </div>
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3 text-xs">
                <div>
                  <span className="text-ink-500 font-medium block">Verified By</span>
                  <span className="font-semibold text-ink-900">{doc.contentVerification.verifiedBy}</span>
                </div>
                <div>
                  <span className="text-ink-500 font-medium block">Date & Time</span>
                  <span className="font-semibold text-ink-900">{formatDateTime(doc.contentVerification.at)}</span>
                </div>
                <div>
                  <span className="text-ink-500 font-medium block">Recorded Result</span>
                  <span className="font-semibold text-ink-900">
                    {doc.contentVerification.result === 'complete'
                      ? 'Complete — Logged & Routed'
                      : 'Returned with Feedback'}
                  </span>
                </div>
              </div>
              {doc.contentVerification.remarks && (
                <div className="mt-2.5 rounded-lg bg-ink-50 p-2.5 text-xs text-ink-700 border border-ink-100">
                  <span className="font-semibold text-ink-900">Remarks: </span>
                  <span>{doc.contentVerification.remarks}</span>
                </div>
              )}
            </div>
          )}

          {/* Detected CESS Official Signatories Tracker (College Secretary · Dept. Chairperson · College Dean) */}
          {officialSignatories.length > 0 && (
            <OfficialSignatoriesStrip signatories={officialSignatories} className="mt-6" />
          )}

          {/* Action Toolbar for Authorized Roles */}
          {(canResubmit ||
            canSecretaryCheck ||
            isReviewerForDoc ||
            canResumeDeferred ||
            canSecretaryFinalize ||
            canSecretaryRecordExternalReturn ||
            canSecretaryRelease ||
            canSign) && (
            <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl bg-brand-50/70 p-4 ring-1 ring-inset ring-brand-200">
              <div className="flex-1 min-w-[200px]">
                <p className="text-xs font-bold uppercase tracking-wide text-brand-800">
                  Actions available for you
                </p>
                <p className="text-xs text-ink-600">
                  {canResubmit
                    ? doc.status === 'deferred'
                      ? 'Review the deferral reason above and resubmit updated documents when ready.'
                      : 'Review the comments above and upload corrected documents.'
                    : canSecretaryCheck
                    ? 'Automatic check confirmed required attachments are present. Verify that the content inside is correct before routing.'
                    : canApproveDefer
                    ? `This document is assigned to ${currentStep?.label ?? OFFICE_LABEL[user.role as keyof typeof OFFICE_LABEL]}. Approve to advance it to the next stage, or defer it with a reason.`
                    : isReviewerForDoc
                    ? `Record the decision of the ${currentStep?.label ?? OFFICE_LABEL[user.role as keyof typeof OFFICE_LABEL]}.`
                    : canResumeDeferred
                    ? 'This document is currently deferred. Resume it to return it to the active review workflow.'
                    : canSecretaryFinalize
                    ? 'All reviews completed. Ready to mark for release or forward to an external office.'
                    : canSecretaryRecordExternalReturn
                    ? 'Record when the document returns from the external office.'
                    : 'Record the release to the requester once collected and attach the signed scan.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canSign && !canApproveDefer && (
                  <Button variant="secondary" onClick={() => setIsSignatureOpen(true)} icon={PenLine}>
                    Apply electronic signature
                  </Button>
                )}
                {canResubmit && (
                  <Button onClick={handleOpenResubmit} icon={RotateCcw}>
                    Resubmit Corrected Document
                  </Button>
                )}

                {canSecretaryCheck && (
                  <Button onClick={handleOpenCheck} icon={CheckCircle2}>
                    Verify Content & Route
                  </Button>
                )}

                {canApproveDefer && (
                  <>
                    <Button onClick={handleOpenApprove} icon={CheckCircle2}>
                      Approve
                    </Button>
                    <Button variant="secondary" onClick={handleOpenDefer} icon={Clock}>
                      Defer
                    </Button>
                  </>
                )}

                {isReviewerForDoc && !canApproveDefer && (
                  <>
                    {allowedReviewOpts.some((o) => o.kind === 'approve') && (
                      <Button onClick={() => handleOpenReview('approve')} icon={CheckCircle2}>
                        Approve Document
                      </Button>
                    )}
                    {allowedReviewOpts.some((o) => o.kind === 'endorse') && (
                      <Button
                        variant={allowedReviewOpts.some((o) => o.kind === 'approve') ? 'secondary' : 'primary'}
                        onClick={() => handleOpenReview('endorse')}
                        icon={allowedReviewOpts.some((o) => o.kind === 'approve') ? UserCheck : CheckCircle2}
                      >
                        {allowedReviewOpts.some((o) => o.kind === 'approve')
                          ? 'Endorse to Chancellor'
                          : 'Verify & Endorse'}
                      </Button>
                    )}
                    {allowedReviewOpts.some((o) => o.kind === 'endorse_higher') && (
                      <Button variant="secondary" onClick={() => handleOpenReview('endorse_higher')} icon={UserCheck}>
                        Endorse to Higher Office
                      </Button>
                    )}
                    {allowedReviewOpts.some((o) => o.kind === 'return' || o.kind === 'reject') && (
                      <Button variant="secondary" onClick={() => handleOpenReview('return')} icon={RotateCcw}>
                        Return / Disapprove
                      </Button>
                    )}
                  </>
                )}

                {canResumeDeferred && (
                  <Button
                    variant="secondary"
                    onClick={handleResumeDeferred}
                    loading={reopenBusy}
                    loadingText="Resuming…"
                    icon={RotateCcw}
                  >
                    Resume for Review
                  </Button>
                )}

                {canSecretaryFinalize && (
                  <>
                    <Button onClick={handleMarkReady} icon={PackageCheck}>
                      Mark Ready for Pickup
                    </Button>
                    <Button
                      onClick={() => {
                        setExternalOffice(db.externalOffices[0]?.id ?? 'hrmo')
                        setExternalTransferDate(new Date().toISOString().slice(0, 10))
                        setExternalHandedBy(user.name)
                        setExternalReference('')
                        setExternalRemarks('')
                        setIsExternalOpen(true)
                      }}
                      variant="secondary"
                      icon={Building2}
                    >
                      Send to External Office
                    </Button>
                  </>
                )}

                {canSecretaryRecordExternalReturn && (
                  <Button
                    onClick={() => {
                      setExtReturnDate(new Date().toISOString().slice(0, 10))
                      setExtReturnOutcome('signed')
                      setExtReturnRemarks('')
                      setIsExternalReturnOpen(true)
                    }}
                    icon={CheckCircle2}
                  >
                    Record Return from External Office
                  </Button>
                )}

                {canSecretaryRelease && (
                  <Button onClick={handleOpenRelease} icon={PackageCheck}>
                    Record Release to Requester
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Document Metadata Grid (REQ-REC-1, REQ-REC-2, REQ-TRK-2) */}
          <div className="mt-6 border-t border-ink-100 pt-6">
            <DefinitionList
              items={[
                {
                  label: 'Control Number & Revision',
                  value: <span className="font-mono font-bold text-brand-900">{controlNumber(doc)}</span>,
                  hint: `Revision ${String(doc.revision).padStart(2, '0')}${doc.encodedBySecretary ? ' · Walk-in encoded by College Secretary' : ''}`,
                },
                ...(!isStudent ? [{
                  label: 'Repository Folder',
                  value: (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {currentFolder ? (
                        <div className="flex items-center gap-1.5 font-semibold text-ink-900">
                          <Folder className="size-4 text-brand-600" />
                          <span>{currentFolder.name}</span>
                          <Badge tone="brand" dot={false} className="capitalize text-3xs">
                            {currentFolder.category}
                          </Badge>
                        </div>
                      ) : (
                        <span className="text-ink-500 italic">Unassigned (Root Repository)</span>
                      )}
                      {canOrganizeFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            setTargetFolderId(doc.folderId ?? '')
                            setIsMoveFolderOpen(true)
                          }}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
                        >
                          <FolderOpen className="size-3" /> Change Folder
                        </button>
                      )}
                    </div>
                  ),
                  hint: currentFolder?.purpose || 'Custom repository folder classification',
                }] : []),
                {
                  label: 'Document Type',
                  value: <span className="wrap-anywhere">{docType?.name ?? '—'}</span>,
                  hint: `Audience: ${docType?.audience === 'student' ? 'Students' : 'Faculty'}`,
                },
                {
                  label: 'Document Number',
                  value: <span className="wrap-anywhere">{doc.documentNumber ?? 'None provided'}</span>,
                },
                {
                  label: 'Document Title',
                  value: <span className="font-semibold text-ink-900">{doc.title}</span>,
                },
                {
                  label: 'Institutional Origin',
                  value: (
                    <Badge tone={doc.origin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                      {doc.origin === 'IDS' ? 'IDS (Integrated Developmental School)' : 'CESS (College of Education and Social Sciences)'}
                    </Badge>
                  ),
                  hint: 'Derived from account and affiliation',
                },
                {
                  label: 'Requester',
                  value: requester ? `${requester.name} (${requester.department})` : '—',
                  hint: requester?.email,
                },
                {
                  label: 'Current Status',
                  value: <StatusBadge doc={doc} audience={isReqUser ? 'requester' : 'staff'} db={db} />,
                  hint: doc.status === 'submitted' ? 'Awaiting College Secretary content verification' : undefined,
                },
                {
                  label: 'Current Office Location',
                  value: isReqUser ? locationLabel(doc, db) : locationLabelForStaff(doc, db),
                  hint: `Arrived on ${formatDate(doc.officeSince)} (${plural(doc.routeIndex, 'step')} completed)`,
                },
                {
                  label: 'Date & Time Received',
                  value: formatDateTime(doc.submittedAt),
                  hint: 'Sealed automatic timestamp',
                },
                {
                  label: 'Last Updated Time',
                  value: formatDateTime(doc.updatedAt),
                },
                {
                  label: 'Standard Processing Time',
                  value: docType
                    ? `${docType.processingDays[0]} to ${docType.processingDays[1]} working days`
                    : '—',
                  hint: delayed ? 'Past the standard turnaround threshold (Delayed)' : 'Within normal timeframe',
                },
                {
                  label: 'Estimated Turnaround Target',
                  value: estimatedCompletionDate ? formatDate(estimatedCompletionDate) : '—',
                  hint: docType ? `Target completion within ${docType.processingDays[1]} working days` : undefined,
                },
              ]}
            />
          </div>
        </div>
      </Card>

      {/* Section 1: Submitted Documents & Attachments (Separated from Routing Path) */}
      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-ink-100 mb-4">
          <div>
            <h2 className="text-base font-bold text-ink-950">Submitted Files & Attachments</h2>
            <p className="text-xs text-ink-500">
              Official forms and uploaded documents available for verification and review.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-200">
              {doc.attachments.filter((a) => a.revision === doc.revision).length} file(s) in {revisionLabel(doc.revision)}
            </span>
          </div>
        </div>

        {/* Automated Checklist Verification Result (REQ-REQT-2, REQ-REQT-3) */}
        {!isStudent && docType && docType.requirements.length > 0 && (
          <div className="mb-5 rounded-xl border border-brand-200 bg-brand-50/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-100 pb-2.5">
              <div className="flex items-center gap-2">
                <FileCheck2 className="size-4 text-brand-700" />
                <span className="text-xs font-bold uppercase tracking-wider text-brand-900">
                  Automated Checklist Verification Result — {docType.name}
                </span>
              </div>
              <Badge tone="success" dot={false}>
                Checklist Completeness: Passed
              </Badge>
            </div>

            <div className="mt-3 space-y-2">
              {docType.requirements.map((req) => {
                const attached = currentAttachments.find((a) => a.requirementId === req.id)
                return (
                  <div
                    key={req.id}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg p-2.5 text-xs ring-1 ring-inset ${
                      attached
                        ? 'bg-white text-ink-900 ring-success-200'
                        : req.required
                        ? 'bg-danger-50/50 text-danger-900 ring-danger-200'
                        : 'bg-ink-50/50 text-ink-600 ring-ink-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {attached ? (
                        <CheckCircle2 className="size-4 shrink-0 text-success-600" />
                      ) : (
                        <span className="size-4 grid place-items-center rounded-full bg-ink-200 text-ink-600 text-[10px] font-bold">
                          -
                        </span>
                      )}
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-ink-900">{req.label}</span>
                          <Badge tone={req.required ? 'brand' : 'neutral'} dot={false} className="text-[10px] py-0 px-1.5">
                            {req.required ? 'Required' : 'Optional'}
                          </Badge>
                        </div>
                        {req.source && <p className="text-[11px] text-ink-500 mt-0.5">Source: {req.source}</p>}
                      </div>
                    </div>

                    <div className="text-right">
                      {attached ? (
                        <span className="inline-flex items-center gap-1.5 font-mono text-2xs font-semibold text-success-800 bg-success-50 px-2 py-0.5 rounded border border-success-200">
                          <FileText className="size-3 text-success-600" />
                          {attached.name} ({formatSize(attached.sizeKb)})
                        </span>
                      ) : (
                        <span className="text-2xs text-ink-400 italic">
                          {req.required ? 'Missing required attachment' : 'Not attached (Optional)'}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <p className="mt-3 text-2xs text-ink-500 italic">
              Checked automatically against document type checklist before reaching College Secretary. Content verification focuses on document accuracy.
            </p>
          </div>
        )}

        <AttachmentList db={db} doc={doc} />
      </Card>

      {signatures.length > 0 && (
        <Card className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="document-signatures" tabIndex={-1} className="scroll-mt-20 text-base font-bold text-ink-950">Signatories</h2>
            <Button variant="secondary" size="sm" icon={Eye} onClick={() => {
              setPreviewAttachmentId('overview')
              setIsPreviewModalOpen(true)
            }}>View signed summary</Button>
          </div>
          <div className="font-serif">
            <SignatureList signatures={signatures} doc={doc} />
          </div>
        </Card>
      )}

      {/* Section 2: Institutional Review Route Journey */}
      <Card className="p-6">
        <div className="space-y-4">
          <div className="pb-3 border-b border-ink-100">
            <h2 className="text-base font-bold text-ink-950">
              Institutional Route Journey ({doc.origin})
            </h2>
            <p className="text-xs text-ink-500">
              Step-by-step approval journey and recorded audit milestones across offices
            </p>
          </div>

          <div className="max-w-2xl pt-2">
            <RouteProgress doc={doc} db={db} />
          </div>
        </div>
      </Card>

      {/* ========================================================================= */}
      {/* DIALOGS                                                                   */}
      {/* ========================================================================= */}

      {/* 1. Resubmit Dialog (REQ-SUB-8) */}
      <Dialog
        open={isResubmitOpen && canResubmit}
        onClose={() => setIsResubmitOpen(false)}
        title="Resubmit Corrected Document"
        description="Attach your corrected files below. Your request will retain the same control number with an incremented revision number and will return to the College Secretary."
        busy={resubmitBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsResubmitOpen(false)} disabled={resubmitBusy}>
              Cancel
            </Button>
            <Button
              onClick={handleResubmitSubmit}
              loading={resubmitBusy}
              loadingText="Resubmitting…"
              icon={Send}
            >
              Resubmit Document
            </Button>
          </>
        }
      >
        <form className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-2.5 text-xs text-ink-700 border border-slate-200">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-ink-900">Control Number:</span>
              <span className="font-mono font-medium text-brand-700">{controlNumber(doc)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-ink-900">Revision:</span>
              <span className="rounded bg-brand-100 px-2 py-0.5 font-bold text-brand-800">
                Rev {doc.revision} → Rev {doc.revision + 1}
              </span>
            </div>
          </div>

          <Field label="Document Title" required error={resubmitErrors.title}>
            <Input
              type="text"
              value={resubmitTitle}
              onChange={(e) => {
                setResubmitTitle(e.target.value)
                if (resubmitErrors.title) setResubmitErrors((prev) => ({ ...prev, title: undefined }))
              }}
            />
          </Field>

          <DocumentNumberField
            value={resubmitDocumentNumber}
            required={docType?.documentNumberRequired}
            disabled={resubmitBusy}
            error={resubmitErrors.documentNumber}
            onChange={(value) => {
              setResubmitDocumentNumber(value)
              if (resubmitErrors.documentNumber) setResubmitErrors((previous) => ({ ...previous, documentNumber: undefined }))
            }}
          />

          {isCustom && (
            <>
              <Field label="Custom document type" required error={resubmitErrors.customType}>
                <Input
                  maxLength={CUSTOM_DOCUMENT_TYPE_LIMIT}
                  value={resubmitCustomType}
                  onChange={(event) => {
                    setResubmitCustomType(event.target.value)
                    if (resubmitErrors.customType) setResubmitErrors((previous) => ({ ...previous, customType: undefined }))
                  }}
                />
              </Field>
              <Field label="Description or purpose" required error={resubmitErrors.description}>
                <Textarea
                  value={resubmitDesc}
                  onChange={(event) => {
                    setResubmitDesc(event.target.value)
                    if (resubmitErrors.description) setResubmitErrors((previous) => ({ ...previous, description: undefined }))
                  }}
                />
              </Field>
            </>
          )}

          <Field
            label="What changes did you make?"
            required
            error={resubmitErrors.general}
            hint="Explain how you addressed the comments provided by the reviewing office."
          >
            <Textarea
              rows={3}
              value={resubmitNote}
              onChange={(e) => {
                setResubmitNote(e.target.value)
                if (resubmitErrors.general) setResubmitErrors((prev) => ({ ...prev, general: undefined }))
              }}
              placeholder="e.g. Attached the signed certification and updated page 2..."
            />
          </Field>

          <div>
            <label className="block text-sm font-semibold text-ink-800">Attach Corrected Files</label>
            <div className="rounded-xl border border-dashed border-brand-200 bg-brand-50/40 p-4">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-100">
                <Paperclip className="size-3.5" aria-hidden /> Attach File
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  className="sr-only"
                  onChange={handleResubmitFileChosen}
                />
              </label>
            </div>
            {resubmitFiles.length > 0 && (
              <ul className="mt-3 space-y-1 rounded-lg border border-ink-100 p-2">
                {resubmitFiles.map((f, i) => (
                  <li key={i} className="flex items-center justify-between text-xs text-ink-800">
                    <span className="truncate">{f.name} ({f.sizeKb} KB)</span>
                    <button
                      type="button"
                      onClick={() => setResubmitFiles((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-danger-600 hover:underline"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {currentAttachments.length > 0 && (
              <div className="mt-3 rounded-lg bg-ink-50/70 p-2.5 text-xs border border-ink-100">
                <span className="font-semibold text-ink-800">Files on Record (Revision {doc.revision}):</span>
                <ul className="mt-1.5 space-y-1 text-ink-600">
                  {currentAttachments.map((a) => (
                    <li key={a.id} className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 truncate">
                        <FileText className="size-3.5 text-ink-400 shrink-0" />
                        <span className="truncate">{a.name}</span>
                      </div>
                      <span className="text-ink-400 text-[11px] shrink-0 ml-2">({formatSize(a.sizeKb)})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </form>
      </Dialog>

      {/* 2. Secretary Content Verification & Completeness Check Dialog */}
      <Dialog
        open={isCheckOpen}
        onClose={() => setIsCheckOpen(false)}
        size="xl"
        title="Verify Content & Log Submission"
        description="The automatic completeness checker has verified that all required attachments are present. Review the uploaded files for content correctness, then mark Complete to log and route, Return if content issues are found, or Disapprove / Reject if the submission is invalid."
        busy={checkBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsCheckOpen(false)} disabled={checkBusy}>
              Cancel
            </Button>
            <Button
              onClick={handleCheckRequirements}
              loading={checkBusy}
              variant={checkDecision === 'return' || checkDecision === 'reject' ? 'danger' : 'primary'}
              icon={checkDecision === 'return' ? AlertCircle : checkDecision === 'reject' ? X : CheckCircle2}
            >
              {checkDecision === 'return'
                ? 'Return for Content Issues'
                : checkDecision === 'reject'
                ? 'Disapprove & Reject Submission'
                : 'Mark Complete, Log & Route'}
            </Button>
          </>
        }
      >
        <form className="space-y-6">
          {/* Automatic Completeness Check Result Banner */}
          <div className="flex items-center justify-between rounded-xl bg-success-50 p-4 text-xs text-success-700 ring-1 ring-inset ring-success-100">
            <div className="flex items-center gap-2 font-semibold">
              <FileCheck2 className="size-4 shrink-0" />
              <span>{isCustom ? 'Review the custom document type, purpose, and any supporting files.' : 'Automatic Completeness Check Result: All required attachments are present'}</span>
            </div>
            <Badge tone="success" dot={false}>
              Auto-Check Passed
            </Badge>
          </div>

          {/* Uploaded Files for Content Inspection */}
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">
              Uploaded Files to Inspect ({currentAttachments.length})
            </p>
            <ul className="divide-y divide-ink-100 rounded-xl ring-1 ring-ink-100">
              {currentAttachments.map((a) => {
                const req = docType?.requirements.find((r) => r.id === a.requirementId)
                return (
                  <li key={a.id} className="flex items-center justify-between gap-3 bg-white px-3.5 py-2.5 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText className="size-4 shrink-0 text-brand-600" />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink-900">{a.name}</p>
                        <p className="text-ink-500">
                          {req ? req.label : 'Additional file'} · {formatSize(a.sizeKb)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewAttachmentId(a.id)
                          setIsPreviewModalOpen(true)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 transition-colors"
                        title="Inspect and read document content before deciding"
                      >
                        <Eye className="size-3.5 text-brand-600" /> Preview
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const result = await downloadPermittedDocument(user, doc, a, docType?.name)
                          if (!result.success) toast.error('Download unavailable', result.error)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-ink-50 px-3 py-1.5 text-xs font-semibold text-ink-700 ring-1 ring-inset ring-ink-200 hover:bg-ink-100 transition-colors"
                        title="Download file for offline inspection"
                      >
                        <Download className="size-3.5" /> Download
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>

          {/* Verification Result Selector */}
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-ink-500">
              Content Verification Result
            </p>
            <Segmented
              label="Verification Result"
              value={checkDecision}
              onChange={(v) => {
                setCheckDecision(v)
                setCheckErrors({})
              }}
              options={[
                { value: 'complete', label: 'Complete', icon: CheckCircle2 },
                { value: 'return', label: 'Return for Issues', icon: RotateCcw },
                { value: 'reject', label: 'Disapprove', icon: XCircle },
              ]}
            />
            <p className="mt-2 text-xs text-ink-600">
              {checkDecision === 'complete' && 'All content and required attachments are accurate and meet institutional standards.'}
              {checkDecision === 'return' && 'Document has content issues and will be returned to the requester for correction.'}
              {checkDecision === 'reject' && 'Submission is invalid or disapproved; will not proceed further.'}
            </p>
          </div>

          {checkDecision === 'return' && docType && docType.requirements.length > 0 && (
            <div className="space-y-2 rounded-xl bg-danger-50/40 p-3.5 ring-1 ring-inset ring-danger-100">
              <p className="text-xs font-bold text-danger-800">
                Optional: Flag specific attachments that contain incorrect or incomplete information
              </p>
              <div className="space-y-1.5">
                {docType.requirements.map((req) => {
                  const isFlagged = flaggedReqIds.includes(req.id)
                  return (
                    <Checkbox
                      key={req.id}
                      checked={isFlagged}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setFlaggedReqIds((prev) => [...prev, req.id])
                        } else {
                          setFlaggedReqIds((prev) => prev.filter((id) => id !== req.id))
                        }
                      }}
                      label={<span className="text-xs font-semibold text-ink-900">{req.label}</span>}
                    />
                  )
                })}
              </div>
            </div>
          )}

          {checkDecision === 'complete' && (
            <div className="space-y-3">
              {isCurrentOfficeSignatoryDetected && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                  <p className="font-bold">Signatory slot detected for College Secretary</p>
                  <p className="mt-0.5 text-[11px] text-emerald-800">
                    Choosing Electronic Signature will automatically stamp your saved e-signature and date onto the document.
                  </p>
                </div>
              )}
              <SignatureMethodSelector
                user={user}
                method={checkSignatureMethod}
                onMethodChange={(next) => {
                  setCheckSignatureMethod(next)
                  if (checkErrors.signature) setCheckErrors((prev) => ({ ...prev, signature: undefined }))
                }}
                error={checkErrors.signature}
              />
            </div>
          )}

          <Field
            label={
              checkDecision === 'return'
                ? 'Reasons for Returning (Content Issues)'
                : checkDecision === 'reject'
                ? 'Reasons for Disapproval / Rejection'
                : 'Verification Remarks'
            }
            required={checkDecision === 'return' || checkDecision === 'reject'}
            optional={checkDecision === 'complete'}
            error={checkErrors.reasons}
            hint={
              checkDecision === 'return'
                ? 'Required: Explain what information inside the document or attachments is incorrect or incomplete.'
                : checkDecision === 'reject'
                ? 'Required: Explain why this submission is disapproved/rejected. The requester will receive this notification.'
                : 'Optional note recorded with your content verification.'
            }
          >
            <Textarea
              rows={3}
              value={checkReasons}
              onChange={(e) => {
                setCheckReasons(e.target.value)
                if (checkErrors.reasons) setCheckErrors({})
              }}
              placeholder={
                checkDecision === 'return'
                  ? 'e.g. Page 2 of the form is unsigned, or the attached certification is missing the instructor signature...'
                  : checkDecision === 'reject'
                  ? 'e.g. Document does not meet institutional academic requirements or ineligible request...'
                  : 'Content verified complete and accurate. Logging and routing...'
              }
            />
          </Field>
        </form>
      </Dialog>

      {/* 3A. Role-Based Approve Confirmation Dialog (Chairperson, Dean, OVCAF, OVCSAS) */}
      <Dialog
        open={isApproveDialogOpen}
        onClose={() => setIsApproveDialogOpen(false)}
        size="lg"
        title={`Approve Document — ${currentStep?.label ?? OFFICE_LABEL[user.role as keyof typeof OFFICE_LABEL]}`}
        description={`Confirm your approval for ${controlNumber(doc)}. The document will automatically advance to the next designated workflow stage.`}
        busy={approveBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsApproveDialogOpen(false)} disabled={approveBusy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="approve-document-form"
              icon={CheckCircle2}
              loading={approveBusy}
              loadingText="Approving…"
            >
              Approve
            </Button>
          </>
        }
      >
        <form id="approve-document-form" onSubmit={handleApproveSubmit} className="space-y-5">
          <div className="rounded-xl border border-brand-200 bg-brand-50/70 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-brand-950">{doc.title}</span>
              <span className="font-mono font-semibold text-brand-800">{controlNumber(doc)}</span>
            </div>
            <p className="text-brand-800">
              Next workflow stage:{' '}
              <strong className="text-brand-950">{OFFICE_LABEL[resolvedApproveNextOffice]}</strong>
            </p>
          </div>

          {user.role === 'dean' && (
            <Field
              label="Next Workflow Stage"
              hint="Route directly to the College Secretary for release processing, or forward to a higher university office when required."
            >
              <Select
                value={approveTargetOffice}
                onChange={(e) => setApproveTargetOffice(e.target.value as OfficeId | '')}
              >
                <option value="">College Secretary (Final College Approval — Release Processing)</option>
                <option value="vcaf">OVCAF (Vice Chancellor for Administration &amp; Finance)</option>
                <option value="ovcsas">OVCSAS (Vice Chancellor for Student Affairs &amp; Services)</option>
                <option value="ovcaa">OVCAA (Vice Chancellor for Academic Affairs)</option>
              </Select>
            </Field>
          )}

          {(user.role === 'vcaf' || user.role === 'ovcsas') && (
            <Field
              label="Next Workflow Stage"
              hint="Route to the College Secretary for counter release, or forward to the Office of the Chancellor if highest-level sign-off is required."
            >
              <Select
                value={approveTargetOffice}
                onChange={(e) => setApproveTargetOffice(e.target.value as OfficeId | '')}
              >
                <option value="">College Secretary (Final Approval — Release Processing)</option>
                <option value="chancellor">Office of the Chancellor (OC)</option>
              </Select>
            </Field>
          )}

          {isCurrentOfficeSignatoryDetected && currentUserOfficialRole && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
              <p className="font-bold">
                Signatory slot detected for {OFFICIAL_OFFICE_LABELS[currentUserOfficialRole]}
              </p>
              <p className="mt-0.5 text-[11px] text-emerald-800">
                Approving with Electronic Signature will automatically stamp your saved e-signature and date directly onto the document.
              </p>
            </div>
          )}

          <SignatureMethodSelector
            user={user}
            method={approveSignatureMethod}
            onMethodChange={(next) => {
              setApproveSignatureMethod(next)
              if (approveErrors.signature) setApproveErrors({})
            }}
            error={approveErrors.signature}
          />

          <Field
            label="Approval Remarks (Optional)"
            hint="Optional notes to record in the document approval history and activity timeline."
          >
            <Textarea
              rows={3}
              value={approveRemarks}
              onChange={(e) => setApproveRemarks(e.target.value)}
              placeholder="Enter optional approval notes or leave blank…"
            />
          </Field>
        </form>
      </Dialog>

      {/* 3B. Role-Based Defer Confirmation Dialog (Chairperson, Dean, OVCAF, OVCSAS) */}
      <Dialog
        open={isDeferDialogOpen}
        onClose={() => setIsDeferDialogOpen(false)}
        title={`Defer Document — ${currentStep?.label ?? OFFICE_LABEL[user.role as keyof typeof OFFICE_LABEL]}`}
        description={`Deferring ${controlNumber(doc)} sets its status to Deferred (not approved) and notifies the previous handling office and requester.`}
        busy={deferBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsDeferDialogOpen(false)} disabled={deferBusy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="defer-document-form"
              variant="secondary"
              icon={Clock}
              loading={deferBusy}
              loadingText="Deferring…"
            >
              Confirm Defer
            </Button>
          </>
        }
      >
        <form id="defer-document-form" onSubmit={handleDeferSubmit} className="space-y-4">
          <div className="rounded-xl border border-warning-200 bg-warning-50/70 p-3.5 text-xs text-warning-950">
            <p className="font-bold flex items-center gap-1.5">
              <Clock className="size-4 text-warning-700 shrink-0" aria-hidden />
              Document will be marked as Deferred
            </p>
            <p className="mt-1 leading-relaxed text-warning-900">
              A deferred document will not advance as approved. Your identity, role, timestamp, and reason will be recorded in the activity timeline, and the previous handler and requester will be notified.
            </p>
          </div>

          <Field
            label="Reason for Deferring"
            required
            error={deferError}
            hint="Explain clearly why this document is being deferred and what is needed before it can proceed."
          >
            <Textarea
              rows={4}
              value={deferReason}
              onChange={(e) => {
                setDeferReason(e.target.value)
                if (deferError) setDeferError('')
              }}
              placeholder="e.g. Pending budget verification, missing endorsement details, or awaiting supporting schedule confirmation…"
            />
          </Field>
        </form>
      </Dialog>

      {/* 3. Reviewing Office Action Dialog */}
      <Dialog
        open={isReviewOpen}
        onClose={() => setIsReviewOpen(false)}
        size="lg"
        title={`Review Document — ${currentStep?.label ?? OFFICE_LABEL[user.role as keyof typeof OFFICE_LABEL]}`}
        description="Record your decision on this document. You can endorse it, approve it, return it for revisions, or disapprove/reject it."
        busy={reviewBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsReviewOpen(false)} disabled={reviewBusy}>
              Cancel
            </Button>
            <Button
              onClick={handleReviewSubmit}
              loading={reviewBusy}
              variant={reviewKind === 'return' || reviewKind === 'reject' ? 'danger' : 'primary'}
            >
              {reviewKind === 'return'
                ? 'Return for Correction'
                : reviewKind === 'reject'
                ? 'Disapprove & Reject Document'
                : reviewKind === 'approve'
                ? 'Approve Document'
                : reviewKind === 'endorse_higher'
                ? 'Endorse to Higher Office'
                : 'Endorse Document'}
            </Button>
          </>
        }
      >
        <form className="space-y-6">
          {/* Pre-Action Document Inspection */}
          <div className="flex items-center justify-between rounded-xl bg-brand-50/70 p-3.5 ring-1 ring-inset ring-brand-200 text-xs">
            <div className="flex items-center gap-2.5">
              <FileText className="size-4 text-brand-700 shrink-0" />
              <div>
                <p className="font-bold text-brand-950">Inspect Document & Attachments</p>
                <p className="text-[11px] text-brand-800">
                  Read the full submission and verify attached files before recording your decision.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setPreviewAttachmentId(undefined)
                setIsPreviewModalOpen(true)
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-brand-800 shadow-xs ring-1 ring-ink-200 hover:bg-brand-50 transition-colors"
            >
              <Eye className="size-3.5 text-brand-600" /> Preview Document
            </button>
          </div>

          {/* Action to Record (Visual Segmented Card Selector - REQ-ROUTE-5..8) */}
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-500">
              Select Decision Action <span className="text-danger-600">*</span>
            </p>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {/* 1. Endorse or Approve */}
              {allowedReviewOpts
                .filter(
                  (o) =>
                    o.kind === 'endorse' ||
                    o.kind === 'approve' ||
                    o.kind === 'endorse_higher',
                )
                .map((opt) => (
                  <button
                    key={opt.kind}
                    type="button"
                    onClick={() => {
                      setReviewKind(opt.kind)
                      if (reviewErrors.remarks) setReviewErrors({})
                    }}
                    className={`flex flex-col items-start rounded-xl p-3 text-left ring-1 transition-all ${
                      reviewKind === opt.kind
                        ? 'bg-brand-50/90 ring-2 ring-brand-600 shadow-xs'
                        : 'bg-white ring-ink-200 hover:bg-ink-50/70'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-bold text-brand-900">
                      <CheckCircle2 className="size-3.5 text-brand-600" />
                      {opt.kind === 'approve'
                        ? 'Approve Document'
                        : opt.kind === 'endorse_higher'
                        ? 'Endorse Higher'
                        : 'Endorse Document'}
                    </span>
                    <span className="mt-1 text-2xs text-ink-600 leading-tight">
                      {opt.kind === 'approve'
                        ? 'Final office approval — route to Secretary for release'
                        : opt.kind === 'endorse_higher'
                        ? `Forward to OVCAF, OVCSAS, or OVCAA for higher approval`
                        : `Forward to ${opt.next ? OFFICE_LABEL[opt.next] : 'next reviewing office'}`}
                    </span>
                  </button>
                ))}

              {/* 2. Return for Correction */}
              {allowedReviewOpts.some((o) => o.kind === 'return') && (
                <button
                  type="button"
                  onClick={() => {
                    setReviewKind('return')
                    if (reviewErrors.remarks) setReviewErrors({})
                  }}
                  className={`flex flex-col items-start rounded-xl p-3 text-left ring-1 transition-all ${
                    reviewKind === 'return'
                      ? 'bg-warning-50/90 ring-2 ring-warning-600 shadow-xs'
                      : 'bg-white ring-ink-200 hover:bg-ink-50/70'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-bold text-warning-900">
                    <RotateCcw className="size-3.5 text-warning-700" />
                    Return for Correction
                  </span>
                  <span className="mt-1 text-2xs text-ink-600 leading-tight">
                    Return to requester with feedback to correct missing/erroneous files
                  </span>
                </button>
              )}

              {/* 3. Disapprove / Reject */}
              {allowedReviewOpts.some((o) => o.kind === 'reject') && (
                <button
                  type="button"
                  onClick={() => {
                    setReviewKind('reject')
                    if (reviewErrors.remarks) setReviewErrors({})
                  }}
                  className={`flex flex-col items-start rounded-xl p-3 text-left ring-1 transition-all ${
                    reviewKind === 'reject'
                      ? 'bg-danger-50/90 ring-2 ring-danger-600 shadow-xs'
                      : 'bg-white ring-ink-200 hover:bg-ink-50/70'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-bold text-danger-900">
                    <XCircle className="size-3.5 text-danger-600" />
                    Disapprove / Reject
                  </span>
                  <span className="mt-1 text-2xs text-ink-600 leading-tight">
                    Officially disapprove and close the document request
                  </span>
                </button>
              )}
            </div>
          </div>

          {reviewKind === 'endorse_higher' && (
            <Field
              label="Target Higher Approving Office"
              required
              hint="Choose the university office that should review and act on this document next."
            >
              <Select
                value={reviewTargetOffice}
                onChange={(e) => setReviewTargetOffice(e.target.value as OfficeId)}
              >
                <option value="vcaf">OVCAF (Vice Chancellor for Administration &amp; Finance)</option>
                <option value="ovcsas">OVCSAS (Vice Chancellor for Student Affairs &amp; Services)</option>
                <option value="ovcaa">OVCAA (Vice Chancellor for Academic Affairs)</option>
              </Select>
            </Field>
          )}

          {(reviewKind === 'approve' || reviewKind === 'endorse' || reviewKind === 'endorse_higher') && (
            <div className="space-y-3">
              {isCurrentOfficeSignatoryDetected && currentUserOfficialRole && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                  <p className="font-bold">
                    Signatory slot detected for {OFFICIAL_OFFICE_LABELS[currentUserOfficialRole]}
                  </p>
                  <p className="mt-0.5 text-[11px] text-emerald-800">
                    Choosing Electronic Signature will automatically stamp your saved e-signature and date directly onto the document.
                  </p>
                </div>
              )}
              <SignatureMethodSelector
                user={user}
                method={reviewSignatureMethod}
                onMethodChange={(next) => {
                  setReviewSignatureMethod(next)
                  if (reviewErrors.signature) setReviewErrors((prev) => ({ ...prev, signature: undefined }))
                }}
                error={reviewErrors.signature}
              />
            </div>
          )}

          <Field
            label="Remarks / Comments"
            required={reviewKind === 'return' || reviewKind === 'reject'}
            error={reviewErrors.remarks}
            hint={
              reviewKind === 'return'
                ? 'Please explain what needs to be corrected. The requester will review your comments.'
                : reviewKind === 'reject'
                ? 'Please state the reason for disapproving/rejecting this document. The requester will review your comments.'
                : 'Optional notes to accompany your endorsement or approval.'
            }
          >
            <Textarea
              rows={3}
              value={reviewRemarks}
              onChange={(e) => {
                setReviewRemarks(e.target.value)
                if (reviewErrors.remarks) setReviewErrors({})
              }}
              placeholder={
                reviewKind === 'reject'
                  ? 'Enter the official reason for disapproving this document...'
                  : 'Enter your comments or decision rationale...'
              }
            />
          </Field>
        </form>
      </Dialog>

      {/* 4. Secretary Send to External Office Dialog (REQ-EXT-1, REQ-EXT-2) */}
      <Dialog
        open={isExternalOpen}
        onClose={() => setIsExternalOpen(false)}
        title="Record Transfer to External Office"
        description="Record the transfer of physical or electronic documents to an external university office (HRMO, Registrar, Budget/Accounting) with transfer date, hand-off person, and reference numbers."
        busy={externalBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsExternalOpen(false)} disabled={externalBusy}>
              Cancel
            </Button>
            <Button onClick={handleSendExternal} loading={externalBusy} icon={Building2}>
              Record Office Transfer
            </Button>
          </>
        }
      >
        <form className="space-y-4">
          <Field label="External University Office" required>
            <Select
              value={externalOffice}
              onChange={(e) => setExternalOffice(e.target.value)}
            >
              {db.externalOffices.map((ext) => (
                <option key={ext.id} value={ext.id}>
                  {ext.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Transfer Date" required>
              <Input
                type="date"
                value={externalTransferDate}
                onChange={(e) => setExternalTransferDate(e.target.value)}
                required
              />
            </Field>

            <Field label="Handed Over By" required error={externalErrors.handedBy}>
              <Input
                type="text"
                value={externalHandedBy}
                onChange={(e) => {
                  setExternalHandedBy(e.target.value)
                  if (externalErrors.handedBy) setExternalErrors({})
                }}
              />
            </Field>
          </div>

          <Field label="Notes / Reference Number" optional hint="Tracking slip, transmittal number, or endorsement memo reference">
            <Input
              type="text"
              value={externalReference}
              onChange={(e) => setExternalReference(e.target.value)}
              placeholder="e.g. HRMO-2026-0891 or Transmittal Slip #42"
            />
          </Field>

          <Field label="Transfer Notes & Instructions" optional>
            <Textarea
              rows={2}
              value={externalRemarks}
              onChange={(e) => setExternalRemarks(e.target.value)}
              placeholder="e.g. Sent for verification of service credits and step increment endorsement..."
            />
          </Field>
        </form>
      </Dialog>

      {/* 5. Secretary Record External Return Dialog (REQ-EXT-3) */}
      <Dialog
        open={isExternalReturnOpen}
        onClose={() => setIsExternalReturnOpen(false)}
        title="Record Return from External Office"
        description="Record that the document has returned from the external office back to the College Secretary, including return date and processing outcome."
        busy={extReturnBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsExternalReturnOpen(false)} disabled={extReturnBusy}>
              Cancel
            </Button>
            <Button onClick={handleExternalReturn} loading={extReturnBusy} icon={CheckCircle2}>
              Record Return
            </Button>
          </>
        }
      >
        <form className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Return Date" required>
              <Input
                type="date"
                value={extReturnDate}
                onChange={(e) => setExtReturnDate(e.target.value)}
                required
              />
            </Field>

            <Field label="Outcome / Result" required>
              <Select
                value={extReturnOutcome}
                onChange={(e) => setExtReturnOutcome(e.target.value as ExternalReturnOutcome)}
              >
                {EXTERNAL_RETURN_OUTCOMES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field label="Return Notes & Findings" optional>
            <Textarea
              rows={3}
              value={extReturnRemarks}
              onChange={(e) => setExtReturnRemarks(e.target.value)}
              placeholder="e.g. Processed and signed by HRMO representative; service record verified."
            />
          </Field>
        </form>
      </Dialog>

      {/* 6. Secretary Release Dialog */}
      <Dialog
        open={isReleaseOpen}
        onClose={() => setIsReleaseOpen(false)}
        title="Release Document & Archive Record"
        description="Record the final collection of the document and attach a scanned copy of the final signed document. Once recorded, the status updates to Released and moves to the read-only College Archive."
        busy={releaseBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsReleaseOpen(false)} disabled={releaseBusy}>
              Cancel
            </Button>
            <Button onClick={handleReleaseSubmit} loading={releaseBusy} icon={PackageCheck}>
              Confirm Release & Archive
            </Button>
          </>
        }
      >
        <form className="space-y-6">
          <Field
            label="Name of Person Who Received Document"
            required
            error={releaseErrors.receivedBy}
            hint="Enter the full name of the student, faculty member, or authorized representative."
          >
            <Input
              type="text"
              value={releaseReceivedBy}
              onChange={(e) => {
                setReleaseReceivedBy(e.target.value)
                if (releaseErrors.receivedBy) setReleaseErrors({})
              }}
              placeholder="e.g. Maria Santos"
            />
          </Field>

          {/* Attach scanned copy of final signed document */}
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink-800">
              <span>Scanned Copy of Final Signed Document</span>
              <InfoTooltip content="Attach a scanned PDF or image of the final signed document for the permanent archive record." />
            </div>
            <div className="rounded-xl border border-dashed border-brand-200 bg-brand-50/40 p-4">
              {releaseSignedFile ? (
                <div className="flex items-center justify-between rounded-lg bg-success-50/60 px-3 py-2 text-xs ring-1 ring-success-200">
                  <span className="flex items-center gap-2 font-semibold text-ink-900">
                    <FileCheck2 className="size-4 text-success-600" />
                    {releaseSignedFile.name} ({releaseSignedFile.sizeKb} KB)
                  </span>
                  <button
                    type="button"
                    onClick={() => setReleaseSignedFile(null)}
                    className="text-ink-400 hover:text-danger-600"
                    aria-label="Remove signed file"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              ) : (
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-white px-3.5 py-2 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50 shadow-xs transition-colors">
                  <UploadCloud className="size-4" aria-hidden /> Attach Scanned Signed Document
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    className="sr-only"
                    onChange={handleSignedFileChosen}
                  />
                </label>
              )}
            </div>
          </div>
        </form>
      </Dialog>

      {/* Move / Assign Document to Folder Dialog */}
      <Dialog
        open={isMoveFolderOpen}
        onClose={() => setIsMoveFolderOpen(false)}
        title="Organize Document into Folder"
        description="Assign this document request to a dedicated folder to categorize it for accreditation, departmental reviews, or special portfolios."
        busy={moveFolderBusy}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setIsMoveFolderOpen(false)}
              disabled={moveFolderBusy}
            >
              Cancel
            </Button>
            <Button
              onClick={handleMoveFolder}
              loading={moveFolderBusy}
              icon={Folder}
            >
              Save Folder
            </Button>
          </>
        }
      >
        <form onSubmit={handleMoveFolder} className="space-y-4">
          <Field label="Repository Folder" hint="Choose a custom folder to organize this document, or leave unassigned">
            <Select
              value={targetFolderId}
              onChange={(e) => setTargetFolderId(e.target.value)}
            >
              <option value="">-- None (Root Repository) --</option>
              {(db.folders || []).filter((f) => !f.origin || f.origin === (doc.origin ?? 'CESS')).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.category})
                </option>
              ))}
            </Select>
          </Field>
        </form>
      </Dialog>

      {isSignatureOpen && <SignDocumentDialog key={doc.id} doc={doc} user={user} onClose={() => setIsSignatureOpen(false)} />}

      {/* 5. In-App Document & Attachment Previewer Modal (Zero-download inspection) */}
      {previewModalOpen && doc && (
        <DocumentPreviewModal
          open={previewModalOpen}
          onClose={() => {
            setIsPreviewModalOpen(false)
            if (linkedAttachment) setDismissedAttachmentLinkKey(linkedAttachment.key)
          }}
          doc={doc}
          db={db}
          initialAttachmentId={activePreviewAttachmentId}
        />
      )}
    </div>
  )
}
