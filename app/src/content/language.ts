/**
 * CESS DocuFlow — Interface Language
 * ---------------------------------------------------------------------------
 * Every user-facing name for offices, roles, statuses, and history steps is
 * defined here so wording stays consistent and human across the whole app.
 *
 * Writing rules (see LANGUAGE_GUIDE.md):
 *  - Speak like a helpful college staff member, not like software.
 *  - Keep official terms users must recognise (Endorse, OVCAA, College
 *    Secretary) and explain them in plain words where helpful.
 *  - Never invent a status, stage, or promise that the record cannot support.
 */
import type { Database, DocRecord, ExternalOfficeId, HistoryEntry, NotificationPreference, OfficeId, Origin, Role, Status } from '../data/types'
import { formatDate } from '../lib/time'

export const OFFICE_LABEL: Record<OfficeId, string> = {
  secretary: 'College Secretary',
  chairperson: 'Department Chairperson',
  ids_principal: 'IDS Principal',
  dean: 'College Dean',
  ovcaa: 'OVCAA',
  vcaf: 'OVCAF',
  ovcsas: 'OVCSAS',
  chancellor: 'Office of the Chancellor (OC)',
}

/** Concise office titles for compact tables, badges, and route steppers. */
export const SHORT_OFFICE_LABEL: Record<OfficeId, string> = {
  secretary: 'Secretary',
  chairperson: 'Chair',
  ids_principal: 'Principal',
  dean: 'Dean',
  ovcaa: 'OVCAA',
  vcaf: 'OVCAF',
  ovcsas: 'OVCSAS',
  chancellor: 'OC',
}

/** Short plain-language explanations shown where an office name may be unfamiliar. */
export const OFFICE_HELP: Record<OfficeId, string> = {
  secretary: 'Receives, records, and releases all CESS documents.',
  chairperson: 'Head of your department; reviews and endorses documents.',
  ids_principal: 'Head of the Integrated Developmental School; reviews IDS documents.',
  dean: 'Head of the College of Education and Social Sciences.',
  ovcaa: 'Office of the Vice Chancellor for Academic Affairs — handles university-level academic approvals.',
  vcaf: 'Office of the Vice Chancellor for Administration and Finance (OVCAF) — handles administrative and financial reviews and approvals.',
  ovcsas: 'Office of the Vice Chancellor for Student Affairs and Services (OVCSAS) — handles student affairs and services reviews and approvals.',
  chancellor: 'Office of the Chancellor (OC) — the highest approving office of MSU at Naawan.',
}

export const EXTERNAL_LABEL: Record<string, string> = {
  hrmo: 'Human Resource Management Office (HRMO)',
  registrar: "Registrar's Office",
  budget_accounting: 'Budget and Accounting Office',
}

export const EXTERNAL_SHORT: Record<string, string> = {
  hrmo: 'HRMO',
  registrar: 'Registrar',
  budget_accounting: 'Budget and Accounting',
}

export function externalOfficeLabel(id: ExternalOfficeId, db?: Pick<Database, 'externalOffices'>): string {
  const found = db?.externalOffices?.find((o) => o.id === id)
  return found?.label ?? EXTERNAL_LABEL[id] ?? id
}

export function externalOfficeShort(id: ExternalOfficeId, db?: Pick<Database, 'externalOffices'>): string {
  const found = db?.externalOffices?.find((o) => o.id === id)
  return found?.shortLabel ?? EXTERNAL_SHORT[id] ?? id
}

export const ROLE_LABEL: Record<Role, string> = {
  student: 'Student',
  faculty: 'Faculty Member',
  secretary: 'College Secretary',
  chairperson: 'Department Chairperson',
  ids_principal: 'IDS Principal',
  dean: 'College Dean',
  ovcaa: 'OVCAA',
  vcaf: 'OVCAF',
  ovcsas: 'OVCSAS',
  chancellor: 'Chancellor',
}

export const REGISTRATION_ROLES: readonly { value: Role; label: string }[] = [
  { value: 'student', label: 'Student' },
  { value: 'faculty', label: 'Faculty Member' },
  { value: 'ids_principal', label: 'IDS Principal' },
  { value: 'chairperson', label: 'Department Chairperson' },
  { value: 'dean', label: 'College Dean' },
  { value: 'vcaf', label: 'OVCAF' },
  { value: 'ovcsas', label: 'OVCSAS' },
  { value: 'chancellor', label: 'Chancellor' },
]

export const REGISTRATION_DEPARTMENT_OPTIONS = [
  'BSEd English',
  'BSEd Mathematics',
  'MSEd Sciences',
  'BEED General Curriculum',
  'Master of Secondary Mathematics',
  'Master of General Science',
  'Department of Secondary and Elementary Education',
  'Department of Social Sciences and Humanities',
  'Integrated Development School (Faculty)',
] as const

export const REGISTRATION_DEPARTMENT_LABELS: Partial<
  Record<(typeof REGISTRATION_DEPARTMENT_OPTIONS)[number], string>
> = {
  'Department of Secondary and Elementary Education':
    '(DSEE) Department of Secondary and Elementary Education',
  'Department of Social Sciences and Humanities':
    '(DSSH) Department of Social Sciences and Humanities',
}

export const UNIT_SCHOOL_LABEL: Record<Origin, string> = {
  CESS: 'CESS Main Campus',
  IDS: 'Integrated Development School',
}

export const IDS_PRINCIPAL_ORIGIN: Origin = 'IDS'
export const IDS_PRINCIPAL_UNIT_LABEL = UNIT_SCHOOL_LABEL.IDS
export const IDS_PRINCIPAL_DEPARTMENT = 'Integrated Development School (IDS Principal)'

export function formatUnitLabel(origin?: Origin): string {
  return origin === 'IDS' ? UNIT_SCHOOL_LABEL.IDS : UNIT_SCHOOL_LABEL.CESS
}

export function formatRoleTitle(user: { role: Role; origin?: Origin }): string {
  if (user.role === 'faculty') {
    return user.origin === 'IDS' ? 'IDS Faculty' : 'CESS Faculty'
  }
  return ROLE_LABEL[user.role]
}

export const NOTIFICATION_PREF_LABEL: Record<NotificationPreference, string> = {
  both: 'External Email and In-System Notifications (Recommended)',
  email_only: 'External University Email Only',
  in_system_only: 'In-System Notifications Only',
}

export const ROLE_OFFICE: Partial<Record<Role, OfficeId>> = {
  secretary: 'secretary',
  chairperson: 'chairperson',
  ids_principal: 'ids_principal',
  dean: 'dean',
  ovcaa: 'ovcaa',
  vcaf: 'vcaf',
  ovcsas: 'ovcsas',
  chancellor: 'chancellor',
}

export function isRequester(role: Role): boolean {
  return role === 'student' || role === 'faculty'
}

export function isReviewer(role: Role): boolean {
  return ['chairperson', 'ids_principal', 'dean', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor'].includes(role)
}

export function controlNumber(doc: Pick<DocRecord, 'controlBase' | 'revision'>): string {
  return `${doc.controlBase}-REV${String(doc.revision).padStart(2, '0')}`
}

export function revisionLabel(rev: number): string {
  return `Revision ${String(rev).padStart(2, '0')}`
}

/** Compute the fiscal/academic year (e.g. "2026-2027") for a given date (defaults to now). */
export function fiscalYearForDate(dateInput?: string | Date): string {
  const date = dateInput instanceof Date ? dateInput : dateInput ? new Date(dateInput) : new Date()
  const valid = isNaN(date.getTime()) ? new Date() : date
  const year = valid.getFullYear()
  const month = valid.getMonth() + 1
  return month >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`
}

export function currentFiscalYear(): string {
  return fiscalYearForDate(new Date())
}

export function docAcademicYear(doc: { academicYear?: string; submittedAt?: string }): string {
  if (doc.academicYear && doc.academicYear.trim()) {
    return doc.academicYear.trim().replace(/^AY\s*/i, '')
  }
  return fiscalYearForDate(doc.submittedAt)
}

/* ---------------------------------------------------------------------------
 * Status language
 * ------------------------------------------------------------------------- */

export type Tone = 'brand' | 'neutral' | 'success' | 'warning' | 'danger' | 'ids' | 'dsee' | 'dssh'

export interface StatusView {
  label: string
  tone: Tone
}

/**
 * Short badge text for a document's current status.
 * `audience` adapts wording: requesters see where their document is in
 * everyday words; staff see the office that must act.
 */
export function statusView(doc: DocRecord, audience: 'requester' | 'staff', db?: Pick<Database, 'externalOffices'>): StatusView {
  const step = doc.route[doc.routeIndex]
  switch (doc.status) {
    case 'submitted':
      return {
        label: audience === 'requester' ? 'Waiting for Requirements Check' : 'Needs Requirements Check',
        tone: audience === 'requester' ? 'brand' : 'warning',
      }
    case 'returned':
      return { label: 'Returned for Correction', tone: 'danger' }
    case 'deferred':
      return { label: 'Deferred', tone: 'warning' }
    case 'rejected':
      return { label: 'Disapproved / Rejected', tone: 'danger' }
    case 'with_office':
      if (step?.stage === 'final') {
        return {
          label: audience === 'requester' ? 'Approved — Preparing for Release' : 'Approved — Ready to Process',
          tone: audience === 'requester' ? 'brand' : 'warning',
        }
      }
      return { label: `With ${step?.label ?? (doc.currentOffice ? OFFICE_LABEL[doc.currentOffice] : 'an office')}`, tone: 'brand' }
    case 'with_external':
      return { label: `At ${doc.externalOffice ? externalOfficeShort(doc.externalOffice, db) : 'an external office'}`, tone: 'brand' }
    case 'ready':
      return { label: audience === 'requester' ? 'Ready for Pickup' : 'Ready for Release', tone: 'success' }
    case 'released':
      return { label: 'Released', tone: 'neutral' }
  }
}

/** Filter-menu labels for the fixed status list (REQ-TRK-1). */
export const STATUS_FILTER_LABEL: Record<Status, string> = {
  submitted: 'Waiting for requirements check',
  returned: 'Returned for correction',
  deferred: 'Deferred',
  rejected: 'Disapproved / Rejected',
  with_office: 'Under review',
  with_external: 'At an external office',
  ready: 'Ready for release',
  released: 'Released',
}

/** Where the document is right now, in plain words. */
export function locationLabel(doc: DocRecord, db?: Pick<Database, 'externalOffices'>): string {
  if (doc.status === 'returned') return 'With you (the requester)'
  if (doc.status === 'deferred') return `Deferred by ${doc.deferInfo?.office ?? 'Reviewing Office'}`
  if (doc.status === 'ready') return 'College Secretary (Ready for Release)'
  if (doc.status === 'submitted') return 'College Secretary (Completeness Check)'
  if (doc.status === 'rejected') return `Disapproved by ${doc.rejectionInfo?.office ?? 'Office'}`
  if (doc.status === 'with_external' && doc.externalOffice) return externalOfficeLabel(doc.externalOffice, db)
  if (doc.status === 'released') return 'Released to requester'
  const step = doc.route[doc.routeIndex]
  if (step?.label) return step.label
  if (doc.currentOffice) return OFFICE_LABEL[doc.currentOffice]
  return '—'
}

export function locationLabelForStaff(doc: DocRecord, db?: Pick<Database, 'externalOffices'>): string {
  if (doc.status === 'returned') return 'Requester (for correction)'
  if (doc.status === 'deferred') return `Deferred by ${doc.deferInfo?.office ?? 'Reviewing Office'}`
  if (doc.status === 'rejected') return `Disapproved by ${doc.rejectionInfo?.office ?? 'Office'}`
  return locationLabel(doc, db)
}

/**
 * Sentence explaining the requester's document status — written as if a
 * staff member were explaining it at the counter.
 */
export function requesterMessage(doc: DocRecord, delayed: boolean, db?: Pick<Database, 'externalOffices'>): { title: string; body: string } {
  const step = doc.route[doc.routeIndex]
  const office = step?.label ?? (doc.currentOffice ? OFFICE_LABEL[doc.currentOffice] : '')
  switch (doc.status) {
    case 'submitted':
      return {
        title: 'Request received',
        body: 'Required attachments are complete. The College Secretary will verify document contents before routing for review.',
      }
    case 'returned':
      return {
        title: 'Returned for correction',
        body: 'Please check the feedback below, update your document, and submit again.',
      }
    case 'deferred':
      return {
        title: 'Document Deferred',
        body: doc.deferInfo
          ? `Deferred by ${doc.deferInfo.office} (${doc.deferInfo.by}). Reason: “${doc.deferInfo.reasons}”. Please review the deferral reason below.`
          : 'This document has been deferred pending review or further action.',
      }
    case 'rejected':
      return {
        title: 'Document Disapproved / Rejected',
        body: doc.rejectionInfo
          ? `Disapproved by the ${doc.rejectionInfo.office}. Reason: “${doc.rejectionInfo.reasons}”. Resubmission is not permitted for this document.`
          : 'This document has been disapproved / rejected. Resubmission is not permitted for this document.',
      }
    case 'with_office':
      if (step?.stage === 'final') {
        return {
          title: 'Reviews complete',
          body: 'The College Secretary is preparing your document for release. You will be notified once ready for pickup.',
        }
      }
      if (delayed) {
        return {
          title: 'Review delayed',
          body: `Awaiting action from ${office}. Follow-up reminders have been sent.`,
        }
      }
      return {
        title: `Under review at ${office}`,
        body: `Your document is currently being reviewed by ${office}.`,
      }
    case 'with_external': {
      const ext = doc.externalOffice ? externalOfficeLabel(doc.externalOffice, db) : 'an external office'
      return {
        title: `Forwarded to ${ext}`,
        body: 'Sent for external processing. Updates will post once received back.',
      }
    }
    case 'ready':
      return {
        title: 'Ready for pickup',
        body: 'Please visit the College Secretary’s office to claim your signed document.',
      }
    case 'released':
      return {
        title: 'Document released',
        body: doc.release
          ? `Claimed by ${doc.release.receivedBy} on ${formatDate(doc.release.at)}.`
          : 'Archived and released.',
      }
  }
}

/* ---------------------------------------------------------------------------
 * Processing history language
 * ------------------------------------------------------------------------- */

export function historyTitle(e: HistoryEntry): string {
  switch (e.action) {
    case 'submitted':
      return 'Request submitted (automatic completeness check passed)'
    case 'signed':
      return 'Electronic signature applied'
    case 'resubmitted':
      return `Corrected document resubmitted (${revisionLabel(e.revision)})`
    case 'checked_complete':
      return 'Content verified complete by the College Secretary'
    case 'checked_incomplete':
      return 'Returned by the College Secretary for content correction'
    case 'routed':
      return `Recorded and sent to the ${e.target ?? 'next office'}`
    case 'endorsed':
      return e.target ? `Endorsed by the ${e.office} and sent to the ${e.target}` : `Endorsed by the ${e.office}`
    case 'approved':
      return e.target ? `Approved by the ${e.office} and routed to the ${e.target}` : `Approved by the ${e.office}`
    case 'deferred':
      return `Deferred by the ${e.office}`
    case 'returned':
      return `Returned for correction by the ${e.office}`
    case 'rejected':
      return `Disapproved / Rejected by the ${e.office}`
    case 'sent_external':
      return `Sent to the ${e.target ?? 'external office'}`
    case 'returned_external':
      return `Came back from the ${e.target ?? 'external office'}`
    case 'marked_ready':
      return 'Ready for release — requester notified'
    case 'released':
      return 'Released to the requester'
  }
}

export function historyTone(e: HistoryEntry): Tone {
  switch (e.action) {
    case 'returned':
    case 'checked_incomplete':
    case 'rejected':
      return 'danger'
    case 'deferred':
      return 'warning'
    case 'approved':
    case 'marked_ready':
    case 'released':
    case 'signed':
      return 'success'
    case 'endorsed':
    case 'checked_complete':
    case 'routed':
      return 'brand'
    default:
      return 'neutral'
  }
}

/* ---------------------------------------------------------------------------
 * Plain-language error messages — never show raw technical errors.
 * ------------------------------------------------------------------------- */

export const MESSAGES = {
  signInFailed: 'We couldn’t sign you in. Check your email and password, then try again.',
  accountInactive: 'This account has been deactivated. Please contact the College Secretary if you think this is a mistake.',
  loadFailed: 'We couldn’t load your documents. Please check your connection and try again.',
  saveFailed: 'We couldn’t save your changes. Please try again in a moment.',
  notFound: 'We couldn’t find that document. It may have been moved, or the link may be incorrect.',
  notAllowedToAct: 'This document is no longer waiting for your action. Someone may have already recorded a decision — refresh to see the latest status.',
  requiredField: 'Please complete this field.',
  fileTooLarge: (name: string, maxMb = 20) => `“${name}” is larger than ${maxMb} MB. Please attach a smaller file or a compressed scan.`,
  fileWrongType: (name: string) => `“${name}” isn’t a supported file type. Please attach a PDF, JPG, or PNG file.`,
} as const

export function friendlyError(err: unknown): string {
  if (err instanceof FriendlyError) return err.message
  return 'Something went wrong on our side. Please try again in a moment.'
}

/** An error whose message is already safe and helpful to show to users. */
export class FriendlyError extends Error {}

/* ---------------------------------------------------------------------------
 * Client-side PDF Generator for Templates, Syllabi & Audit Downloads
 * (REQ-REQT-9, REQ-REC-6, REQ-INFO-4)
 * ------------------------------------------------------------------------- */

function normalizePdfText(s: string): string {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u00B7]/g, '|')
    .replace(/\u00A0/g, ' ')
}

function escapePdfText(s: string): string {
  return normalizePdfText(s)
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

function wrapPdfLine(text: string, maxChars: number): string[] {
  const clean = normalizePdfText(text).replace(/[^\x20-\x7E]/g, ' ').trimEnd()
  if (!clean) return ['']
  const leadingSpaces = clean.match(/^\s+/)?.[0] ?? ''
  const words = clean.trim().split(/\s+/)
  const out: string[] = []
  let current = leadingSpaces

  for (const word of words) {
    if (word.length > maxChars) {
      if (current.trim()) {
        out.push(current)
        current = leadingSpaces
      }
      for (let i = 0; i < word.length; i += maxChars) {
        out.push(leadingSpaces + word.slice(i, i + maxChars))
      }
      continue
    }
    const candidate = current.trim() ? `${current} ${word}` : `${current}${word}`
    if (candidate.length > maxChars && current.trim()) {
      out.push(current)
      current = `${leadingSpaces}${word}`
    } else {
      current = candidate
    }
  }
  if (current.trim() || out.length === 0) out.push(current)
  return out
}

export function downloadGeneratedPdf(fileName: string, heading: string, lines: string[]) {
  const PAGE_W = 612
  const PAGE_H = 792
  const MARGIN_X = 54
  const RIGHT_X = PAGE_W - MARGIN_X
  const TOP_Y = 744
  const BOTTOM_Y = 64
  const BODY_MAX_CHARS = 86
  const HEADING_MAX_CHARS = 58
  const encoder = new TextEncoder()

  const pages: string[][] = [[]]
  let ops = pages[0]
  let y = TOP_Y

  const startNewPage = () => {
    ops = []
    pages.push(ops)
    y = TOP_Y
    ops.push(
      'BT',
      '/F2 9 Tf',
      '0.35 0.35 0.42 rg',
      `${MARGIN_X} ${y} Td`,
      `(CESS DocuFlow - ${escapePdfText(heading.slice(0, 72))}) Tj`,
      'ET',
      '0 0 0 rg',
      '0.85 0.85 0.90 RG 0.5 w',
      `${MARGIN_X} ${y - 8} m ${RIGHT_X} ${y - 8} l S`,
      '0 0 0 RG',
    )
    y -= 26
  }

  const ensureSpace = (needed: number) => {
    if (y - needed < BOTTOM_Y) startNewPage()
  }

  // Page 1 Institutional Masthead
  ops.push(
    'BT',
    '/F2 13 Tf',
    '0.10 0.10 0.44 rg',
    `${MARGIN_X} ${y} Td`,
    '(MINDANAO STATE UNIVERSITY AT NAAWAN) Tj',
    '0 -16 Td',
    '/F1 10 Tf',
    '0.32 0.32 0.40 rg',
    '(College of Education and Social Sciences - CESS DocuFlow) Tj',
    'ET',
    '0 0 0 rg',
    '0.10 0.10 0.44 RG 1.2 w',
    `${MARGIN_X} ${y - 26} m ${RIGHT_X} ${y - 26} l S`,
    '0 0 0 RG',
  )
  y -= 44

  // Wrapped Bold Document Heading
  const headingLines = wrapPdfLine(heading, HEADING_MAX_CHARS)
  for (const hLine of headingLines) {
    ensureSpace(18)
    ops.push(
      'BT',
      '/F2 13 Tf',
      '0.08 0.08 0.14 rg',
      `${MARGIN_X} ${y} Td`,
      `(${escapePdfText(hLine)}) Tj`,
      'ET',
    )
    y -= 18
  }
  ops.push(
    '0.84 0.84 0.89 RG 0.6 w',
    `${MARGIN_X} ${y + 4} m ${RIGHT_X} ${y + 4} l S`,
    '0 0 0 RG 0 0 0 rg',
  )
  y -= 16

  // Body lines with newline splitting, word-wrapping, section header styling, and pagination
  for (const rawLine of lines) {
    const paragraphs = normalizePdfText(rawLine).split('\n')
    for (const para of paragraphs) {
      const trimmed = para.trim()
      if (!trimmed) {
        y -= 9
        continue
      }

      const isSectionHeading =
        trimmed.length <= 64 &&
        trimmed.endsWith(':') &&
        trimmed === trimmed.toUpperCase() &&
        /[A-Z]/.test(trimmed)

      if (isSectionHeading) {
        ensureSpace(24)
        y -= 4
        ops.push(
          'BT',
          '/F2 10 Tf',
          '0.10 0.10 0.44 rg',
          `${MARGIN_X} ${y} Td`,
          `(${escapePdfText(trimmed)}) Tj`,
          'ET',
          '0 0 0 rg',
        )
        y -= 15
        continue
      }

      const kvMatch = trimmed.match(/^([A-Za-z][A-Za-z0-9 /&-]{1,22}):\s+(.+)$/)
      if (kvMatch) {
        const label = `${kvMatch[1]}:`
        const valueIndent = Math.min(Math.max(label.length * 5.8 + 12, 74), 146)
        const valueMaxChars = Math.max(42, Math.floor((RIGHT_X - (MARGIN_X + valueIndent)) / 5.35))
        const valueWrapped = wrapPdfLine(kvMatch[2], valueMaxChars)
        valueWrapped.forEach((vLine, idx) => {
          ensureSpace(15)
          if (idx === 0) {
            ops.push(
              'BT',
              '/F2 9.5 Tf',
              '0.15 0.15 0.22 rg',
              `${MARGIN_X} ${y} Td`,
              `(${escapePdfText(label)}) Tj`,
              'ET',
              'BT',
              '/F1 9.5 Tf',
              '0.12 0.12 0.16 rg',
              `${(MARGIN_X + valueIndent).toFixed(1)} ${y} Td`,
              `(${escapePdfText(vLine)}) Tj`,
              'ET',
            )
          } else {
            ops.push(
              'BT',
              '/F1 9.5 Tf',
              '0.12 0.12 0.16 rg',
              `${(MARGIN_X + valueIndent).toFixed(1)} ${y} Td`,
              `(${escapePdfText(vLine)}) Tj`,
              'ET',
            )
          }
          y -= 14.5
        })
        continue
      }

      const wrapped = wrapPdfLine(para, BODY_MAX_CHARS)
      for (const wLine of wrapped) {
        ensureSpace(15)
        ops.push(
          'BT',
          '/F1 10 Tf',
          '0.12 0.12 0.16 rg',
          `${MARGIN_X} ${y} Td`,
          `(${escapePdfText(wLine)}) Tj`,
          'ET',
        )
        y -= 14.5
      }
    }
  }

  // Add subtle page footer with page numbers on every page
  const totalPages = pages.length
  pages.forEach((pageOps, idx) => {
    pageOps.push(
      '0.85 0.85 0.90 RG 0.5 w',
      `${MARGIN_X} 46 m ${RIGHT_X} 46 l S`,
      '0 0 0 RG',
      'BT',
      '/F1 8.5 Tf',
      '0.45 0.45 0.52 rg',
      `${MARGIN_X} 34 Td`,
      `(Generated via CESS DocuFlow | Official Institutional Record) Tj`,
      'ET',
      'BT',
      '/F1 8.5 Tf',
      '0.45 0.45 0.52 rg',
      `${RIGHT_X - 58} 34 Td`,
      `(Page ${idx + 1} of ${totalPages}) Tj`,
      'ET',
    )
  })

  // Assemble multi-page PDF 1.4 objects
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: F1 Helvetica, Obj 4: F2 Helvetica-Bold
  // Pages: 5, 7, 9...  Contents: 6, 8, 10...
  const pageIds = pages.map((_, i) => 5 + i * 2)
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
  ]

  pages.forEach((pageOps, i) => {
    const pageId = 5 + i * 2
    const contentId = pageId + 1
    const stream = pageOps.join('\n')
    const streamLen = encoder.encode(stream).length
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>\nendobj\n`,
      `${contentId} 0 obj\n<< /Length ${streamLen} >>\nstream\n${stream}\nendstream\nendobj\n`,
    )
  })

  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).length)
    pdf += obj
  }
  const xrefPos = encoder.encode(pdf).length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`

  const blob = new Blob([encoder.encode(pdf)], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}
