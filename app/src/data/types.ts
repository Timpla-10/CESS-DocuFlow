/**
 * Domain types for CESS DocuFlow.
 * Field names follow the SRS v1.3 (see REQ-REC-1, REQ-TRK-1, REQ-ROUTE-*, REQ-EXT-*, REQ-NOT-7).
 */
import type { ServiceFeedback } from './serviceFeedback'

export type Role =
  | 'student'
  | 'faculty'
  | 'secretary'
  | 'chairperson'
  | 'ids_principal'
  | 'dean'
  | 'ovcaa'
  | 'vcaf'
  | 'ovcsas'
  | 'chancellor'

/** Offices that have accounts and can hold a document (REQ-AUTH-2). */
export type OfficeId = 'secretary' | 'chairperson' | 'ids_principal' | 'dean' | 'ovcaa' | 'vcaf' | 'ovcsas' | 'chancellor'

/** Offices without accounts; the College Secretary records hand-offs for them (REQ-EXT-1). */
export type ExternalOfficeId = string

export interface ExternalOfficeItem {
  id: ExternalOfficeId
  label: string
  shortLabel: string
}

export type ExternalReturnOutcome =
  | 'signed'
  | 'endorsed'
  | 'needs_clarification'
  | 'returned_without_action'
  | 'other'

export const EXTERNAL_RETURN_OUTCOMES: { value: ExternalReturnOutcome; label: string }[] = [
  { value: 'signed', label: 'Signed / Completed' },
  { value: 'endorsed', label: 'Endorsed with Action / Comments' },
  { value: 'needs_clarification', label: 'Needs Additional Requirements / Clarification' },
  { value: 'returned_without_action', label: 'Returned Without Action' },
  { value: 'other', label: 'Other (see notes)' },
]

export interface ExternalTransferInfo {
  office: ExternalOfficeId
  officeName: string
  transferredAt: string
  transferDate?: string
  handedBy: string
  referenceNumber?: string
  notes?: string
  returnedAt?: string
  returnDate?: string
  returnRecordedBy?: string
  returnOutcome?: ExternalReturnOutcome
  returnOutcomeLabel?: string
  returnNotes?: string
}

export type Origin = 'CESS' | 'IDS'

/** Hybrid notification preference toggleable by each user in settings (REQ-NOT-7). */
export type NotificationPreference = 'both' | 'email_only' | 'in_system_only'

export interface User {
  id: string
  idNumber?: string
  name: string
  email: string
  role: Role
  /** Requesters only: where their documents originate (REQ-SUB-6). */
  origin?: Origin
  department: string
  position: string
  active: boolean
  /** User's chosen notification delivery mode (REQ-NOT-7). Defaults to 'both'. */
  notificationPreference?: NotificationPreference
  /** Profile picture URL or compressed data URL. */
  avatarUrl?: string
  /** Saved electronic signature image (PNG data URL) for approvers and faculty. */
  signatureImage?: string
}

export interface Requirement {
  formUrl?: string
  formName?: string
  id: string
  label: string
  required: boolean
  /** Where the requester can obtain the form (REQ-REQT-7). */
  source?: string
  /** Plain-language reason the file is needed. */
  why?: string
}

export interface DocumentType {
  unit?: Origin
  id: string
  name: string
  audience: 'student' | 'faculty'
  summary: string
  documentNumberRequired?: boolean
  requirements: Requirement[]
  /** Downloadable blank form template file name (REQ-REQT-9, REQ-REQT-10). */
  templateName?: string
  templateUrl?: string
  /** Standard processing time in working days [min, max] (REQ-WFM-7). */
  processingDays: [number, number]
  /** Ordered reviewing offices for CESS origin (REQ-ROUTE-1, REQ-ROUTE-2). */
  cessRoute?: OfficeId[]
  /** Ordered reviewing offices for IDS origin (REQ-ROUTE-1, REQ-ROUTE-3). */
  idsRoute?: OfficeId[]
  /** Offices after the College Dean when higher approval is needed (REQ-ROUTE-5). */
  higherApproval: OfficeId[]
}

/** Fixed status list (REQ-TRK-1). "Delayed" is a computed flag, not a status. */
export type Status = 'submitted' | 'returned' | 'deferred' | 'with_office' | 'with_external' | 'ready' | 'released' | 'rejected'

/** One stop in a document's route (REQ-ROUTE-1). */
export interface RouteStep {
  office: OfficeId
  /** check = completeness check, review = endorse/approve, final = release processing. */
  stage: 'check' | 'review' | 'final'
  /** Optional custom label, e.g. for IDS Principal 1st vs 2nd review (REQ-ROUTE-3). */
  label?: string
}

export interface Attachment {
  id: string
  requirementId?: string
  name: string
  fileUrl?: string
  downloadUrl?: string
  previewUrl?: string
  sizeKb: number
  revision: number
  uploadedAt: string
  uploadedBy: string
  /** True if attached by the College Secretary as the final signed copy (REQ-REL-4). */
  isSignedCopy?: boolean
}

export type HistoryAction =
  | 'submitted'
  | 'signed'
  | 'resubmitted'
  | 'checked_complete'
  | 'checked_incomplete'
  | 'routed'
  | 'endorsed'
  | 'approved'
  | 'deferred'
  | 'returned'
  | 'rejected'
  | 'sent_external'
  | 'returned_external'
  | 'marked_ready'
  | 'released'

/** Processing history entry — never deleted (REQ-REC-4). */
export interface HistoryEntry {
  id: string
  at: string
  office: string
  actorName: string
  action: HistoryAction
  /** Destination office label, e.g. for "routed" or "sent_external". */
  target?: string
  remarks?: string
  /** Signature method chosen by approver when approving/endorsing (wet ink vs electronic). */
  signatureMethod?: 'wet' | 'electronic'
  revision: number
}

export interface ReturnInfo {
  office: string
  by: string
  at: string
  reasons: string
  /** Requirement ids flagged for content or completeness issues. */
  missing: string[]
}

export interface DeferInfo {
  office: string
  by: string
  role?: string
  at: string
  reasons: string
}

export interface RejectionInfo {
  office: string
  by: string
  at: string
  reasons: string
}

/** Content verification result recorded by the College Secretary (REQ-REQT-4). */
export interface ContentVerification {
  verifiedBy: string
  at: string
  result: 'complete' | 'returned'
  remarks?: string
}

export interface DocRecord {
  id: string
  /** e.g. MSU-CESS-COM-0012-2026 (revision shown separately as REV01). */
  controlBase: string
  revision: number
  typeId: string
  /** Requester-supplied name for a document in the Others category. */
  customTypeName?: string
  /** Number printed on or assigned to the source document. */
  documentNumber?: string
  /** Academic Year associated with this document (e.g. 2026-2027). */
  academicYear?: string
  signatures?: DocumentSignature[]
  title: string
  description: string
  origin: Origin
  requesterId: string
  status: Status
  currentOffice: OfficeId | null
  externalOffice?: ExternalOfficeId
  externalTransfer?: ExternalTransferInfo
  route: RouteStep[]
  routeIndex: number
  submittedAt: string
  /** When the document arrived at its current location (for "days waiting"). */
  officeSince: string
  updatedAt: string
  attachments: Attachment[]
  /** Names of files that failed after the backend created the request. */
  attachmentUploadWarning?: string[]
  history: HistoryEntry[]
  returnInfo?: ReturnInfo
  deferInfo?: DeferInfo
  rejectionInfo?: RejectionInfo
  /** Automatic completeness check result before reaching the Secretary (REQ-REQT-3, REQ-REQT-4). */
  autoCompletenessPassed?: boolean
  /** Content verification recorded by the College Secretary (REQ-REQT-4). */
  contentVerification?: ContentVerification
  /** True when the record was encoded by the College Secretary for a walk-in submission (REQ-REC-8). */
  encodedBySecretary?: boolean
  /** PB-58: Custom folder assignment in the document repository. */
  folderId?: string
  /** Optional hydrated requester metadata returned by backend queries. */
  requesterName?: string
  requesterDepartment?: string
  requesterRole?: Role
  release?: {
    receivedBy: string
    at: string
    recordedBy: string
    signedFileName?: string
  }
  archived: boolean
  archivedAt?: string
  archivedBy?: string
}

export interface SignaturePlacement {
  attachmentId?: string | null
  page: number
  xPct: number
  yPct: number
  widthPct: number
}

export interface DocumentSignature {
  id: string
  signerId: string
  signerName: string
  office: OfficeId
  signedAt: string
  revision: number
  image: string
  placement?: SignaturePlacement | null
}

export type NotificationKind = 'returned' | 'ready' | 'reminder' | 'update' | 'notice' | 'submitted' | 'rejected'

/** Hybrid notification log entry (REQ-NOT-4, REQ-NOT-7). */
export interface NotificationLog {
  id: string
  kind: NotificationKind
  noticeId?: string
  /** User id of the recipient, or an office id for office reminders. */
  recipientId: string
  recipientLabel: string
  recipientEmail: string
  docId?: string
  subject: string
  body: string
  at: string
  result: 'sent' | 'failed'
  readBy: string[]
  /** Delivery channels used according to the recipient's settings (REQ-NOT-7). */
  channels?: ('email' | 'in_system')[]
}

export type NoticeAudience = 'all' | 'students' | 'faculty' | 'selected_faculty' | 'reviewers' | 'staff'
export type NoticeStatus = 'draft' | 'published'

export interface NoticeAttachment {
  id?: string
  fileName: string
  fileUrl?: string | null
  downloadUrl?: string | null
  previewUrl?: string | null
  htmlPreviewUrl?: string | null
  mimeType?: string | null
  sizeKb?: number | null
  hasStoredAttachment?: boolean
}

export interface Notice {
  id: string
  kind: 'notice' | 'minutes'
  category?: string
  title: string
  summary: string
  fileName: string
  attachments?: NoticeAttachment[]
  attachmentDownloadUrl?: string | null
  attachmentPreviewUrl?: string | null
  hasStoredAttachment?: boolean
  postedBy: string
  postedByOffice: string
  postedAt: string
  readBy: string[]
  status?: NoticeStatus
  targetAudience?: NoticeAudience
  targetUserIds?: string[]
  targetUserNames?: string[]
  publishDate?: string
  expiryDate?: string
  content?: string
}

export interface Subject {
  code: string
  title: string
  semester?: string
  academicYear?: string
  syllabusFile?: string
  syllabusAvailable?: boolean
  syllabusUrl?: string
  syllabusDownloadUrl?: string
  syllabusPreviewUrl?: string
}

export interface SyllabusTemplate {
  fileName: string
  fileUrl?: string
  downloadUrl?: string
  previewUrl?: string
  htmlPreviewUrl?: string
  updatedAt: string
  uploadedBy: string
  fileSize?: string
}

export interface SyllabusVersion {
  version: number
  fileName: string
  fileUrl?: string
  fileSizeKb?: number
  uploadedAt: string
  uploadedBy: string
  changeNote?: string
}

/**
 * Dedicated Course Syllabus Record.
 * Stored separately from regular document requests to facilitate
 * faculty course management, accreditation retrieval, and departmental organization.
 */
export interface SyllabusRecord {
  id: string
  subjectCode: string
  subjectTitle: string
  facultyId: string
  facultyName: string
  facultyUserId?: string
  department: string
  academicYear: string
  semester: string
  fileName: string
  fileUrl?: string
  fileSizeKb?: number
  uploadedAt: string
  description?: string
  status: 'active' | 'archived'
  version?: number
  changeNote?: string
  versionHistory?: SyllabusVersion[]
  templateCompliant?: boolean
}

/**
 * PB-57: Table of Specifications (TOS) Template.
 * Standard institutional test blueprint template maintained by the College Secretary.
 */
export interface TosTemplate {
  fileName: string
  fileUrl?: string
  updatedAt: string
  uploadedBy: string
  fileSize?: string
}

export interface TosCognitiveLevels {
  remembering?: number
  understanding?: number
  applying?: number
  analyzing?: number
  evaluating?: number
  creating?: number
}

/**
 * PB-57: Table of Specifications (TOS) Record.
 * Dedicated curriculum assessment blueprint mapping examination questions to cognitive levels
 * (Remembering, Understanding, Applying, Analyzing, Evaluating, Creating) and Course Learning Outcomes (CLOs).
 * Managed and organized strictly separately from course syllabi and general administrative requests.
 */
export interface TosRecord {
  id: string
  subjectCode: string
  subjectTitle: string
  facultyId: string
  facultyName: string
  facultyUserId?: string
  department: string
  academicYear: string
  semester: string
  term: 'Midterm' | 'Final' | 'Midterm & Final'
  examType: string
  totalItems: number
  cognitiveDistribution?: TosCognitiveLevels
  fileName: string
  fileUrl?: string
  fileSizeKb?: number
  uploadedAt: string
  description?: string
  status: 'active' | 'archived'
}

export type FolderCategory = 'academic' | 'administrative' | 'accreditation' | 'financial' | 'general'

/**
 * PB-58: Custom Document Repository Folder.
 * Allows authorized users (Secretary, Dean, Chairs, Faculty) to create, name, rename,
 * and manage folders in the document repository to organize documents by type, category, or purpose.
 * Enforces role-based access control to prevent unauthorized modifications.
 */
export interface DocumentFolder {
  id: string
  name: string
  description?: string
  category: FolderCategory
  purpose?: string
  createdBy: string
  createdByName: string
  createdByRole: Role
  createdAt: string
  updatedAt: string
  isSystem?: boolean
  origin?: Origin
  allowedRoles?: Role[]
}

export interface FacultyEntry {
  id: string
  userId?: string
  name: string
  department: string
  subjects: Subject[]
}

export type ConsultationStatus = 'pending' | 'responded' | 'completed'

export interface ConsultationUpdate {
  id: string
  message: string
  status: Exclude<ConsultationStatus, 'pending'>
  at: string
}

export interface Consultation {
  id: string
  studentId: string
  assigneeId: string
  purpose: string
  status: ConsultationStatus
  submittedAt: string
  updatedAt: string
  updates: ConsultationUpdate[]
}

export interface Settings {
  reminderEveryDays: number
}

export interface WhitelistEntry {
  id: string
  idNumber: string
  name: string
  email: string
  role: 'student' | 'faculty' | 'chairperson' | 'dean' | 'ids_principal'
  department: string
  origin?: Origin
  term: string
  status: 'pre_registered' | 'activated'
  importedAt: string
  importedBy: string
}

export interface PendingRegistration {
  id: string
  name: string
  email: string
  idNumber?: string
  requestedRole: Role
  department: string
  origin?: Origin
  submittedAt: string
  status: 'pending' | 'approved' | 'rejected'
  rejectionReason?: string
}

export interface Database {
  version: number
  users: User[]
  documentTypes: DocumentType[]
  externalOffices: ExternalOfficeItem[]
  documents: DocRecord[]
  notifications: NotificationLog[]
  notices: Notice[]
  consultations?: Consultation[]
  serviceFeedback?: ServiceFeedback[]
  faculty: FacultyEntry[]
  syllabusTemplate?: SyllabusTemplate
  syllabi?: SyllabusRecord[]
  tosTemplate?: TosTemplate
  tos?: TosRecord[]
  folders?: DocumentFolder[]
  settings: Settings
  counter: number
  whitelist: WhitelistEntry[]
  pendingRegistrations: PendingRegistration[]
}

