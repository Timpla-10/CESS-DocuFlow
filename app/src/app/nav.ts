import {
  Archive,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  ClipboardList,
  FileSpreadsheet,
  Files,
  FolderOpen,
  GraduationCap,
  LayoutDashboard,
  Mail,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  PackageCheck,
  Settings,
  UserRound,
  Users,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { visibleConsultations } from '../data/consultations'
import { reviewInbox, secretaryQueues, visibleDocuments } from '../data/selectors'
import type { Database, Role, User } from '../data/types'

export interface NavItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  /** Number shown beside the item (things waiting for this user). */
  count?: (db: Database, user: User) => number
  countTone?: 'brand' | 'warning' | 'danger'
}

export interface NavSection {
  heading?: string
  items: NavItem[]
}

export function visibleNoticesCount(db: Database, u: User): number {
  const now = new Date().toISOString()
  const isPublisher = u.role === 'secretary' || u.role === 'dean'
  return db.notices.filter((n) => {
    if (!isPublisher) {
      if ((n.status ?? 'published') !== 'published') return false
      const pubDate = n.publishDate || n.postedAt
      if (pubDate > now) return false
      if (n.expiryDate && n.expiryDate < now) return false
      const aud = n.targetAudience ?? 'all'
      if (aud === 'all' && u.role === 'student') return false
      if (aud !== 'all') {
        if (aud === 'students' && u.role !== 'student') return false
        if (aud === 'faculty' && (!u.active || u.role !== 'faculty')) return false
        if (aud === 'selected_faculty') {
          if (!u.active || u.role !== 'faculty') return false
          if (!(n.targetUserIds ?? []).map(String).includes(String(u.id))) return false
        }
        if (
          aud === 'reviewers' &&
          !['chairperson', 'dean', 'ids_principal', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor'].includes(u.role)
        )
          return false
        if (aud === 'staff' && !['secretary', 'admin', 'faculty'].includes(u.role)) return false
      }
    }
    return !n.readBy.includes(u.id)
  }).length
}

const directory: NavItem = { to: '/app/faculty-directory', label: 'CESS Faculty Directory', icon: GraduationCap }
const consultations: NavItem = {
  to: '/app/consultations',
  label: 'Consultations',
  icon: MessagesSquare,
  count: (db, u) =>
    u.role === 'student'
      ? visibleConsultations(db, u).filter((c) => c.status === 'responded').length
      : visibleConsultations(db, u).filter((c) => c.status === 'pending').length,
  countTone: 'warning',
}
const syllabiNav: NavItem = { to: '/app/syllabi', label: 'Course Syllabi', icon: BookOpen }
const tosNav: NavItem = { to: '/app/tos', label: 'Table of Specifications', icon: FileSpreadsheet }
const classRecords: NavItem = { to: '/app/class-records', label: 'CESS Faculty Class Records', icon: ClipboardList }
const facultyProfile: NavItem = { to: '/app/faculty-profile', label: 'CESS Faculty Profile', icon: UserRound }
const serviceFeedback: NavItem = { to: '/app/service-feedback', label: 'Service Feedback', icon: MessageSquare }
const feedbackResults: NavItem = { to: '/app/feedback-results', label: 'Service Feedback Results', icon: BarChart3 }
const notices: NavItem = {
  to: '/app/notices',
  label: 'Notices & Announcements',
  icon: Megaphone,
  count: (db, u) => visibleNoticesCount(db, u),
}

export function navFor(role: Role): NavSection[] {
  switch (role) {
    case 'student':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => visibleDocuments(db, u).filter((d) => d.status === 'returned').length,
              countTone: 'danger',
            },
            {
              to: '/app/my-documents',
              label: 'My Documents',
              icon: FolderOpen,
            },
            consultations,
          ],
        },
        {
          heading: 'College information',
          items: [directory, serviceFeedback],
        },
      ]
    case 'faculty':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => visibleDocuments(db, u).filter((d) => d.status === 'returned').length,
              countTone: 'danger',
            },
            {
              to: '/app/my-documents',
              label: 'My Documents',
              icon: FolderOpen,
            },
            consultations,
          ],
        },
        {
          heading: 'College information',
          items: [notices, facultyProfile],
        },
      ]
    case 'secretary':
      return [
        { items: [{ to: '/app/overview', label: 'Overview', icon: LayoutDashboard }] },
        {
          heading: 'Your tasks',
          items: [
            consultations,
            { to: '/app/requirements-check', label: 'Check Requirements', icon: ClipboardCheck, count: (db) => secretaryQueues(db).toCheck.length, countTone: 'warning' },
            { to: '/app/release', label: 'Ready to Release', icon: PackageCheck, count: (db) => { const q = secretaryQueues(db); return q.toProcess.length + q.ready.length }, countTone: 'brand' },
          ],
        },
        {
          heading: 'Records',
          items: [
            { to: '/app/documents', label: 'All Documents', icon: Files },
            { to: '/app/archive', label: 'Archive', icon: Archive },
            { to: '/app/email-log', label: 'Notifications Log', icon: Mail },
          ],
        },
        {
          heading: 'College information',
          items: [notices, directory, feedbackResults],
        },
        {
          heading: 'Administration',
          items: [
            {
              to: '/app/users',
              label: 'User Management',
              icon: Users,
              count: (db) => (db.pendingRegistrations ?? []).filter((p) => p.status === 'pending').length,
              countTone: 'warning',
            },
            { to: '/app/settings', label: 'System Settings', icon: Settings },
          ],
        },
      ]
    case 'ids_principal':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => reviewInbox(db, u).length,
              countTone: 'warning',
            },
            {
              to: '/app/my-documents',
              label: 'Document Repository',
              icon: FolderOpen,
            },
            consultations,
          ],
        },
        {
          heading: 'College information',
          items: [notices, syllabiNav, tosNav, classRecords, directory, feedbackResults],
        },
      ]
    case 'dean':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => reviewInbox(db, u).length,
              countTone: 'warning',
            },
            {
              to: '/app/my-documents',
              label: 'Document Repository',
              icon: FolderOpen,
            },
            consultations,
          ],
        },
        {
          heading: 'College information',
          items: [notices, syllabiNav, tosNav, classRecords, directory, feedbackResults],
        },
      ]
    case 'chairperson':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => reviewInbox(db, u).length,
              countTone: 'warning',
            },
            {
              to: '/app/my-documents',
              label: 'Document Repository',
              icon: FolderOpen,
            },
            consultations,
          ],
        },
        {
          heading: 'College information',
          items: [notices, directory],
        },
      ]
    case 'ovcaa':
    case 'vcaf':
    case 'ovcsas':
    case 'chancellor':
      return [
        {
          items: [
            {
              to: '/app/dashboard',
              label: 'Dashboard',
              icon: LayoutDashboard,
              count: (db, u) => reviewInbox(db, u).length,
              countTone: 'warning',
            },
            {
              to: '/app/my-documents',
              label: 'Document Repository',
              icon: FolderOpen,
            },
            consultations,
            syllabiNav,
            tosNav,
          ],
        },
        {
          heading: 'College information',
          items: [notices, directory],
        },
      ]
  }
}

/** Where each role lands after signing in. */
export function homeFor(role: Role): string {
  if (
    role === 'student' ||
    role === 'faculty' ||
    role === 'chairperson' ||
    role === 'ids_principal' ||
    role === 'ovcaa' ||
    role === 'vcaf' ||
    role === 'ovcsas' ||
    role === 'chancellor' ||
    role === 'dean'
  )
    return '/app/dashboard'
  if (role === 'secretary') return '/app/overview'
  return '/app/for-review'
}
