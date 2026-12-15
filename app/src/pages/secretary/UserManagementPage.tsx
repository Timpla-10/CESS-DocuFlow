import {
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  ShieldAlert,
  Trash2,
  UploadCloud,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input, Select } from '../../components/form'
import {
  FilterSearchInput,
  FilterSelectField,
  SearchFilterBar,
} from '../../components/SearchFilterBar'
import { useToast } from '../../components/Toast'
import { Badge, Button, Card, CardHeader, EmptyState, PageHeader, Pagination, Segmented, cn } from '../../components/ui'
import {
  IDS_PRINCIPAL_DEPARTMENT,
  IDS_PRINCIPAL_ORIGIN,
  REGISTRATION_DEPARTMENT_LABELS,
  REGISTRATION_DEPARTMENT_OPTIONS,
  ROLE_LABEL,
  UNIT_SCHOOL_LABEL,
  formatUnitLabel,
} from '../../content/language'
import { api, useDb } from '../../data/store'
import type { NotificationPreference, Origin, PendingRegistration, Role, User, WhitelistEntry } from '../../data/types'
import { formatDate } from '../../lib/time'

const ALL_ROLES: Role[] = ['student', 'faculty', 'secretary', 'chairperson', 'ids_principal', 'dean', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor']

const STUDENT_PROGRAMS = REGISTRATION_DEPARTMENT_OPTIONS

const STUDENT_YEAR_LEVELS = [
  '1st Year',
  '2nd Year',
  '3rd Year',
  '4th Year',
  'Grade 7',
  'Grade 8',
  'Grade 9',
  'Grade 10',
  'Grade 11',
  'Grade 12',
] as const

interface ParsedRow {
  idNumber: string
  name: string
  email: string
  role: 'student' | 'faculty' | 'chairperson' | 'dean' | 'ids_principal'
  department: string
  origin: Origin
  valid: boolean
  error?: string
}

export function UserManagementPage() {
  const currentUser = useUser()
  const db = useDb()
  const toast = useToast()

  // Active Tab: 'users' | 'masterlist' | 'pending'
  const [accountLoadError, setAccountLoadError] = useState('')
  useEffect(() => {
    let mounted = true
    api.refreshAccountManagement().catch((error) => {
      if (mounted) setAccountLoadError(error instanceof Error ? error.message : 'Could not load accounts.')
    })
    return () => { mounted = false }
  }, [])

  const [searchParams] = useSearchParams()
  const initialTab = searchParams.get('tab')
  const [activeTab, setActiveTab] = useState<'users' | 'masterlist' | 'pending'>(
    initialTab === 'pending' || initialTab === 'masterlist' ? initialTab : 'users',
  )

  // ---------------------------------------------------------------------------
  // TAB 1: User Directory State & Filters
  // ---------------------------------------------------------------------------
  const [userSearch, setUserSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [originFilter, setOriginFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [userPageSize, setUserPageSize] = useState(10)
  const [userPage, setUserPage] = useState(1)

  // User Create / Edit Dialog State
  const [isUserModalOpen, setIsUserModalOpen] = useState(false)
  const [editingUserId, setEditingUserId] = useState<string | undefined>(undefined)
  const [uIdNumber, setUIdNumber] = useState('')
  const [uName, setUName] = useState('')
  const [uEmail, setUEmail] = useState('')
  const [uPassword, setUPassword] = useState('')
  const [uRole, setURole] = useState<Role>('student')
  const [uOrigin, setUOrigin] = useState<Origin>('CESS')
  const [uDept, setUDept] = useState('')
  const [uProgram, setUProgram] = useState('BSEd English')
  const [uYear, setUYear] = useState('1st Year')
  const [uPos, setUPos] = useState('')
  const [uNotifPref, setUNotifPref] = useState<NotificationPreference>('both')
  const [userBusy, setUserBusy] = useState(false)
  const [userErrors, setUserErrors] = useState<Record<string, string>>({})
  const [deleteUserTarget, setDeleteUserTarget] = useState<User | null>(null)
  const [deleteUserBusy, setDeleteUserBusy] = useState(false)

  // ---------------------------------------------------------------------------
  // TAB 2: Masterlist & Whitelist Import State
  // ---------------------------------------------------------------------------
  const [importTargetRole, setImportTargetRole] = useState<'student' | 'faculty'>('student')
  const [importTerm, setImportTerm] = useState('')
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([])
  const [fileName, setFileName] = useState('')
  const [importBusy, setImportBusy] = useState(false)

  const [whitelistSearch, setWhitelistSearch] = useState('')
  const [whitelistRoleFilter, setWhitelistRoleFilter] = useState('all')
  const [whitelistTermFilter, setWhitelistTermFilter] = useState('all')
  const [whitelistPageSize, setWhitelistPageSize] = useState(10)
  const [whitelistPage, setWhitelistPage] = useState(1)
  const [deleteWhitelistTarget, setDeleteWhitelistTarget] = useState<WhitelistEntry | null>(null)
  const [deleteWhitelistBusy, setDeleteWhitelistBusy] = useState(false)

  // ---------------------------------------------------------------------------
  // TAB 3: Pending Approvals & Rejection Dialog State
  // ---------------------------------------------------------------------------
  const [approveDialogReg, setApproveDialogReg] = useState<PendingRegistration | null>(null)
  const [appRole, setAppRole] = useState<Role>('student')
  const [appDept, setAppDept] = useState('')
  const [appOrigin, setAppOrigin] = useState<Origin>('CESS')
  const [approveBusy, setApproveBusy] = useState(false)

  const [rejectDialogReg, setRejectDialogReg] = useState<PendingRegistration | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [rejectBusy, setRejectBusy] = useState(false)
  const [rejectError, setRejectError] = useState<string>('')

  // ---------------------------------------------------------------------------
  // Derived Data
  // ---------------------------------------------------------------------------
  const pendingRegistrations = useMemo(() => {
    return (db.pendingRegistrations ?? []).filter((p) => p.status === 'pending')
  }, [db.pendingRegistrations])

  const directoryUsers = useMemo(() => {
    const pendingIds = new Set(pendingRegistrations.map((p) => p.id))
    const pendingEmails = new Set(pendingRegistrations.map((p) => p.email.toLowerCase()))
    return db.users.filter((u) => {
      const accountStatus = (u as User & { account_status?: string }).account_status
      if (accountStatus === 'Pending_Verification') return false
      if (pendingIds.has(u.id) || pendingEmails.has(u.email.toLowerCase())) return false
      return true
    })
  }, [db.users, pendingRegistrations])

  const filteredUsers = useMemo(() => {
    return directoryUsers.filter((u) => {
      if (userSearch.trim()) {
        const q = userSearch.toLowerCase()
        const matchedWhitelist = db.whitelist.find((w) => w.email.toLowerCase() === u.email.toLowerCase())
        const idNum = (u.idNumber || matchedWhitelist?.idNumber || '').toLowerCase()
        const matches =
          idNum.includes(q) ||
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.department.toLowerCase().includes(q) ||
          u.position.toLowerCase().includes(q)
        if (!matches) return false
      }
      if (roleFilter !== 'all' && u.role !== roleFilter) return false
      if (originFilter !== 'all' && (u.origin ?? 'CESS') !== originFilter) return false
      if (statusFilter === 'active' && !u.active) return false
      if (statusFilter === 'deactivated' && u.active) return false
      return true
    })
  }, [directoryUsers, db.whitelist, userSearch, roleFilter, originFilter, statusFilter])

  const totalUserPages = Math.max(1, Math.ceil(filteredUsers.length / userPageSize))
  const validUserPage = Math.min(userPage, totalUserPages)
  const paginatedUsers = filteredUsers.slice((validUserPage - 1) * userPageSize, validUserPage * userPageSize)

  useEffect(() => {
    setUserPage(1)
  }, [userSearch, roleFilter, originFilter, statusFilter])

  const whitelistTerms = useMemo(() => {
    return Array.from(new Set((db.whitelist ?? []).map((entry) => entry.term.trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b))
  }, [db.whitelist])

  const filteredWhitelist = useMemo(() => {
    const list = db.whitelist ?? []
    return list.filter((w) => {
      if (whitelistSearch.trim()) {
        const q = whitelistSearch.toLowerCase()
        const matches =
          w.name.toLowerCase().includes(q) ||
          w.email.toLowerCase().includes(q) ||
          w.idNumber.toLowerCase().includes(q) ||
          w.department.toLowerCase().includes(q)
        if (!matches) return false
      }
      if (whitelistRoleFilter !== 'all' && w.role !== whitelistRoleFilter) return false
      if (whitelistTermFilter !== 'all' && w.term !== whitelistTermFilter) return false
      return true
    })
  }, [db.whitelist, whitelistSearch, whitelistRoleFilter, whitelistTermFilter])

  const totalWhitelistPages = Math.max(1, Math.ceil(filteredWhitelist.length / whitelistPageSize))
  const validWhitelistPage = Math.min(whitelistPage, totalWhitelistPages)
  const paginatedWhitelist = filteredWhitelist.slice(
    (validWhitelistPage - 1) * whitelistPageSize,
    validWhitelistPage * whitelistPageSize,
  )

  useEffect(() => {
    setWhitelistPage(1)
  }, [whitelistSearch, whitelistRoleFilter, whitelistTermFilter])

  // Metric counts
  const totalUsers = directoryUsers.length
  const activeUsersCount = directoryUsers.filter((u) => u.active).length
  const whitelistCount = (db.whitelist ?? []).length
  const pendingCount = pendingRegistrations.length

  // ---------------------------------------------------------------------------
  // Handlers: User Directory
  // ---------------------------------------------------------------------------
  const openEditUser = (u: User) => {
    const matchedWhitelist = db.whitelist.find((w) => w.email.toLowerCase() === u.email.toLowerCase())
    setEditingUserId(u.id)
    setUIdNumber(u.idNumber || matchedWhitelist?.idNumber || '')
    setUName(u.name)
    setUEmail(u.email)
    setUPassword('')
    setURole(u.role)
    setUOrigin(u.role === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : u.origin ?? 'CESS')
    setUDept(u.role === 'ids_principal' ? IDS_PRINCIPAL_DEPARTMENT : u.department)

    if (u.role === 'student') {
      const parts = u.department.split(',').map((s) => s.trim())
      if (parts.length >= 2) {
        setUProgram(parts[0])
        setUYear(parts[1])
      } else {
        const matchedYear = STUDENT_YEAR_LEVELS.find((y) => u.department.includes(y))
        if (matchedYear) {
          setUYear(matchedYear)
          setUProgram(u.department.replace(matchedYear, '').replace(/[,-]/g, '').trim() || 'BSEd English')
        } else {
          setUProgram(u.department || 'BSEd English')
          setUYear('1st Year')
        }
      }
    } else {
      setUProgram('BSEd English')
      setUYear('1st Year')
    }

    setUPos(u.position || (u.role === 'student' ? 'Student' : ROLE_LABEL[u.role]))
    setUNotifPref(u.notificationPreference ?? 'both')
    setUserErrors({})
    setIsUserModalOpen(true)
  }

  const handleRoleChange = (newRole: Role) => {
    const prevRole = uRole
    setURole(newRole)
    if (newRole === 'ids_principal') {
      setUOrigin(IDS_PRINCIPAL_ORIGIN)
      setUDept(IDS_PRINCIPAL_DEPARTMENT)
      setUserErrors((prev) => {
        const next = { ...prev }
        delete next.department
        return next
      })
    } else if (prevRole === 'ids_principal') {
      if (uDept === IDS_PRINCIPAL_DEPARTMENT) {
        setUDept('')
      }
    }
    if (newRole === 'student') {
      setUPos('Student')
    } else if (newRole === 'faculty') {
      if (uPos === 'Student' || ALL_ROLES.some((r) => ROLE_LABEL[r] === uPos)) {
        setUPos('')
      }
    } else {
      if (!uPos || uPos === 'Student' || ALL_ROLES.some((r) => ROLE_LABEL[r] === uPos)) {
        setUPos(ROLE_LABEL[newRole])
      }
    }
    if (userErrors.position) {
      setUserErrors((prev) => {
        const next = { ...prev }
        delete next.position
        return next
      })
    }
  }

  const handleOriginChange = (newOrigin: Origin) => {
    if (uRole === 'ids_principal') return
    setUOrigin(newOrigin)
  }

  const handleSaveUser = async (e: FormEvent) => {
    e.preventDefault()
    const errors: Record<string, string> = {}
    const trimmedIdNumber = uIdNumber.trim()
    if (!trimmedIdNumber) {
      errors.idNumber = uRole === 'student' ? 'Student ID number is required.' : 'Employee ID number is required.'
    } else if (!/^\d{1,10}$/.test(trimmedIdNumber)) {
      errors.idNumber = 'ID number must be numeric and up to 10 digits (e.g. 1270635).'
    }
    if (!uName.trim()) {
      errors.name = 'Full name is required.'
    }
    const trimmedEmail = uEmail.trim().toLowerCase()
    if (!trimmedEmail) {
      errors.email = 'Institutional email is required.'
    } else if (!trimmedEmail.endsWith('@msunaawan.edu.ph')) {
      errors.email = 'Email must end with @msunaawan.edu.ph.'
    }

    let finalDepartment = uDept.trim()
    if (uRole === 'ids_principal') {
      finalDepartment = IDS_PRINCIPAL_DEPARTMENT
    } else if (uRole === 'student') {
      if (!uProgram) {
        errors.program = 'Academic program is required.'
      }
      if (!uYear) {
        errors.year = 'Year level is required.'
      }
      finalDepartment = `${uProgram}, ${uYear}`
    } else {
      if (!uDept.trim()) {
        errors.department = 'Department or academic unit is required.'
      }
    }

    let finalPosition = uPos.trim()
    if (uRole === 'student') {
      finalPosition = 'Student'
    } else if (uRole === 'faculty') {
      if (!finalPosition) {
        errors.position = 'Academic rank or plantilla position is required for faculty.'
      }
    } else {
      if (!finalPosition) {
        finalPosition = ROLE_LABEL[uRole]
      }
    }

    if (!editingUserId && uPassword) {
      if (uPassword.length < 8 || uPassword.length > 64) {
        errors.password = 'Password must be between 8 and 64 characters long.'
      } else if (!/[A-Z]/.test(uPassword) || !/[a-z]/.test(uPassword) || !/\d/.test(uPassword)) {
        errors.password = 'Password must include at least 1 uppercase letter, 1 lowercase letter, and 1 number.'
      }
    }

    if (Object.keys(errors).length > 0) {
      setUserErrors(errors)
      toast.error('Validation Error', 'Please correct the highlighted fields before saving.')
      return
    }

    setUserErrors({})
    setUserBusy(true)
    try {
      await api.saveUserAccount(currentUser, {
        id: editingUserId,
        idNumber: uIdNumber.trim() || undefined,
        name: uName.trim(),
        email: trimmedEmail,
        ...(!editingUserId && uPassword ? { password: uPassword } : {}),
        role: uRole,
        origin: uRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : uRole === 'student' || uRole === 'faculty' ? uOrigin : undefined,
        department: finalDepartment,
        position: finalPosition,
        notificationPreference: uNotifPref,
      })

      setIsUserModalOpen(false)
      setUPassword('')
      toast.success(
        editingUserId ? 'Account Updated' : 'Account Created',
        editingUserId
          ? `Successfully saved account for ${uName.trim()} (${ROLE_LABEL[uRole]}).`
          : uPassword
            ? `Created account for ${uName.trim()} (${ROLE_LABEL[uRole]}). Share the temporary password securely so they can sign in.`
            : `Created account for ${uName.trim()} (${ROLE_LABEL[uRole]}). Instruct them to set a password via Forgot Password using their university email.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to save user account.'
      toast.error('Save Failed', msg)
    } finally {
      setUserBusy(false)
    }
  }

  const handleToggleUser = async (targetUserId: string, currentActive: boolean) => {
    try {
      await api.setUserActive(currentUser, targetUserId, !currentActive)
      toast.success(
        !currentActive ? 'Account Activated' : 'Account Deactivated',
        !currentActive ? 'User can now sign in.' : 'User will be denied access upon next login.',
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Action failed.'
      toast.error('Action Failed', msg)
    }
  }

  const handleConfirmDeleteUser = async () => {
    if (!deleteUserTarget) return
    setDeleteUserBusy(true)
    try {
      await api.removeUserAccount(currentUser, deleteUserTarget.id)
      toast.info('Account Removed', `${deleteUserTarget.name} (${deleteUserTarget.email}) was removed from the directory.`)
      setDeleteUserTarget(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to remove user account.'
      toast.error('Remove Failed', msg)
    } finally {
      setDeleteUserBusy(false)
    }
  }

  // ---------------------------------------------------------------------------
  // Handlers: Masterlist CSV File Upload & Parsing
  // ---------------------------------------------------------------------------
  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFileName(file.name)

    const reader = new FileReader()
    reader.onload = (event) => {
      const text = event.target?.result as string
      if (!text) return
      parseCsv(text, importTargetRole)
    }
    reader.readAsText(file)
  }

  const parseCsv = (csvText: string, targetRole: 'student' | 'faculty') => {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    if (lines.length <= 1) {
      toast.error('Empty File', 'The uploaded CSV file does not contain any data rows.')
      setParsedRows([])
      return
    }

    const rows: ParsedRow[] = []

    // Skip header line (index 0)
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      // Split by comma while respecting quotes
      const parts = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map((p) => p.replace(/^"|"$/g, '').trim())

      if (parts.length < 3) continue

      const idNumber = parts[0] || `REC-${i}`
      const name = parts[1] || ''
      const email = parts[2]?.toLowerCase() || ''
      const department = parts[3] || (targetRole === 'student' ? 'College of Education' : 'Faculty Member')
      const rawOrigin = parts[4]?.toUpperCase()
      const origin: Origin = rawOrigin === 'IDS' ? 'IDS' : 'CESS'

      let valid = true
      let error = ''

      if (!name) {
        valid = false
        error = 'Missing full name'
      } else if (!email.endsWith('@msunaawan.edu.ph')) {
        valid = false
        error = 'Email must be @msunaawan.edu.ph'
      }

      rows.push({
        idNumber,
        name,
        email,
        role: targetRole,
        department,
        origin,
        valid,
        error,
      })
    }

    setParsedRows(rows)
    toast.info('File Parsed', `Found ${rows.length} rows (${rows.filter((r) => r.valid).length} valid).`)
  }

  const handleCommitImport = async () => {
    const validRows = parsedRows.filter((r) => r.valid)
    if (!validRows.length) {
      toast.error('No Valid Entries', 'There are no valid rows to import into the whitelist.')
      return
    }

    setImportBusy(true)
    try {
      const res = await api.importWhitelist(
        currentUser,
        validRows.map((r) => ({
          idNumber: r.idNumber,
          name: r.name,
          email: r.email,
          role: r.role,
          department: r.department,
          origin: r.origin,
        })),
        importTerm,
      )

      toast.success(
        'Whitelist Imported',
        `Imported ${res.added} new records and updated ${res.updated} existing whitelist entries for ${importTerm}.`,
      )
      setWhitelistTermFilter(importTerm.trim())
      setParsedRows([])
      setFileName('')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Import failed.'
      toast.error('Import Failed', msg)
    } finally {
      setImportBusy(false)
    }
  }

  const handleDownloadTemplate = (type: 'cess_student' | 'ids_student' | 'faculty') => {
    const content = type === 'faculty'
      ? 'Employee ID,Full Name,Institutional Email,Department,Unit,Position\n'
      : 'ID Number,Full Name,Institutional Email,Department,Unit\n'
    const dlName = type === 'faculty' ? 'Faculty_Roster.csv' : type === 'cess_student' ? 'CESS_Student_Masterlist.csv' : 'IDS_Student_Masterlist.csv'
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', dlName)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    toast.info('Template Downloaded', `Downloaded template: ${dlName}`)
  }

  const handleOpenDeleteWhitelist = (entry: WhitelistEntry) => {
    setDeleteWhitelistTarget(entry)
  }

  const handleConfirmDeleteWhitelist = async () => {
    if (!deleteWhitelistTarget) return
    setDeleteWhitelistBusy(true)
    try {
      await api.deleteWhitelistEntry(currentUser, deleteWhitelistTarget.id)
      toast.info('Whitelist Entry Removed', `${deleteWhitelistTarget.name} was removed from the whitelist.`)
      setDeleteWhitelistTarget(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to remove whitelist entry.'
      toast.error('Delete Failed', msg)
    } finally {
      setDeleteWhitelistBusy(false)
    }
  }

  // ---------------------------------------------------------------------------
  // Handlers: Pending Approvals & Rejections
  // ---------------------------------------------------------------------------
  const openApproveModal = (reg: PendingRegistration) => {
    setApproveDialogReg(reg)
    setAppRole(reg.requestedRole)
    setAppDept(reg.requestedRole === 'ids_principal' ? IDS_PRINCIPAL_DEPARTMENT : reg.department)
    setAppOrigin(reg.requestedRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : reg.origin ?? 'CESS')
  }

  const handleApproveRoleChange = (nextRole: Role) => {
    const prevRole = appRole
    setAppRole(nextRole)
    if (nextRole === 'ids_principal') {
      setAppOrigin(IDS_PRINCIPAL_ORIGIN)
      setAppDept(IDS_PRINCIPAL_DEPARTMENT)
    } else if (prevRole === 'ids_principal' && appDept === IDS_PRINCIPAL_DEPARTMENT) {
      setAppDept('')
    }
  }

  const handleConfirmApproval = async () => {
    if (!approveDialogReg) return
    setApproveBusy(true)
    try {
      const created = await api.approvePendingRegistration(currentUser, approveDialogReg.id, {
        role: appRole,
        department: appRole === 'ids_principal' ? IDS_PRINCIPAL_DEPARTMENT : appDept,
        origin: appRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : appRole === 'student' || appRole === 'faculty' ? appOrigin : undefined,
      })
      toast.success(
        'Account Approved & Verified',
        `User ${created.name} (${ROLE_LABEL[created.role]}) is now verified and active.`,
      )
      setApproveDialogReg(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Approval failed.'
      toast.error('Approval Failed', msg)
    } finally {
      setApproveBusy(false)
    }
  }

  const openRejectModal = (reg: PendingRegistration) => {
    setRejectDialogReg(reg)
    setRejectReason('Student/employee record not found in official CESS semester enrollment records.')
    setRejectError('')
  }

  const handleConfirmRejection = async () => {
    if (!rejectDialogReg) return
    if (!rejectReason.trim()) {
      setRejectError('Please provide a reason for rejecting this registration.')
      toast.error('Reason Required', 'A reason is required to reject the registration request.')
      return
    }
    setRejectError('')
    setRejectBusy(true)
    try {
      await api.rejectPendingRegistration(currentUser, rejectDialogReg.id, rejectReason.trim())
      toast.info('Registration Rejected', `Registration for ${rejectDialogReg.name} was rejected.`)
      setRejectDialogReg(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Rejection failed.'
      toast.error('Action Failed', msg)
    } finally {
      setRejectBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      {accountLoadError && <p role="alert" className="rounded-lg bg-danger-50 p-3 text-sm text-danger-800">{accountLoadError}</p>}
      <PageHeader
        eyebrow="System Administration (College Secretary)"
        title="User Management & Whitelist Masterlists"
        description="Manage registered student and faculty accounts, import semester enrollment masterlists for instant authorization, and review unlisted account requests."
      />

      {/* Metric Highlights Overview */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Registered Accounts</p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-ink-900">{totalUsers}</span>
                <span className="text-xs text-ink-500 font-medium">({activeUsersCount} active)</span>
              </div>
            </div>
            <div className="flex size-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
              <Users className="size-5" />
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Pre-Loaded Whitelist</p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-ink-900">{whitelistCount}</span>
                <span className="text-xs text-ink-500 font-medium">official roster records</span>
              </div>
            </div>
            <div className="flex size-11 items-center justify-center rounded-xl bg-purple-50 text-purple-700">
              <FileSpreadsheet className="size-5" />
            </div>
          </div>
        </Card>

        <Card className={cn('p-5 transition-all', pendingCount > 0 ? 'border-warning-300 bg-warning-50/20' : '')}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Pending Account Verifications</p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-ink-900">{pendingCount}</span>
                <span className="text-xs text-ink-500 font-medium">
                  {pendingCount === 1 ? 'applicant waiting' : 'applicants waiting'}
                </span>
              </div>
            </div>
            <div
              className={cn(
                'flex size-11 items-center justify-center rounded-xl',
                pendingCount > 0 ? 'bg-warning-100 text-warning-800' : 'bg-ink-100 text-ink-500',
              )}
            >
              <ShieldAlert className="size-5" />
            </div>
          </div>
        </Card>
      </div>

      {/* Main Tabs Segmented Control */}
      <div className="border-b border-ink-200 pb-3">
        <Segmented<'users' | 'masterlist' | 'pending'>
          value={activeTab}
          onChange={setActiveTab}
          label="User Management Tabs"
          options={[
            {
              value: 'users',
              label: 'Active User Directory',
              icon: Users,
              count: totalUsers,
            },
            {
              value: 'masterlist',
              label: 'Masterlist & Whitelist Import',
              icon: FileSpreadsheet,
              count: whitelistCount,
            },
            {
              value: 'pending',
              label: 'Pending Account Verifications',
              icon: ShieldAlert,
              count: pendingCount,
            },
          ]}
        />
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: ACTIVE USER DIRECTORY                                              */}
      {/* ========================================================================= */}
      {activeTab === 'users' && (
        <Card>
          <CardHeader
            icon={Users}
            title="Authorized User Accounts & Role Assignments"
            description="View, edit roles, and toggle access for all university accounts (@msunaawan.edu.ph)."
          />

          {/* Standardized Search & Filter Bar */}
          <SearchFilterBar
            variant="embedded"
            hasActiveFilters={Boolean(userSearch.trim() || roleFilter !== 'all' || originFilter !== 'all' || statusFilter !== 'all')}
            onReset={() => {
              setUserSearch('')
              setRoleFilter('all')
              setOriginFilter('all')
              setStatusFilter('all')
            }}
          >
            <FilterSearchInput
              label="Search"
              placeholder="Search ID number, name, email, department…"
              value={userSearch}
              onChange={setUserSearch}
            />
            <FilterSelectField
              label="Role"
              value={roleFilter}
              onChange={setRoleFilter}
            >
              <option value="all">All Roles ({db.users.length})</option>
              {ALL_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </FilterSelectField>
            <FilterSelectField
              label="Origin / Unit"
              value={originFilter}
              onChange={setOriginFilter}
            >
              <option value="all">All Units (CESS &amp; IDS)</option>
              <option value="CESS">{UNIT_SCHOOL_LABEL.CESS}</option>
              <option value="IDS">{UNIT_SCHOOL_LABEL.IDS}</option>
            </FilterSelectField>
            <FilterSelectField
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
            >
              <option value="all">All Account Statuses</option>
              <option value="active">Active Only</option>
              <option value="deactivated">Deactivated Only</option>
            </FilterSelectField>
          </SearchFilterBar>

          {/* Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-ink-100 text-xs font-semibold uppercase tracking-wider text-ink-500">
                  <th className="px-5 py-3.5 min-w-[140px]">ID Number</th>
                  <th className="px-5 py-3.5 min-w-[200px]">Name &amp; Department</th>
                  <th className="px-5 py-3.5 min-w-[160px]">Role &amp; Unit</th>
                  <th className="px-5 py-3.5 min-w-[200px]">University Email</th>
                  <th className="px-5 py-3.5 min-w-[110px]">Status</th>
                  <th className="px-5 py-3.5 min-w-[180px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-xs text-ink-500">
                      No user accounts match the selected filters.
                    </td>
                  </tr>
                ) : (
                  paginatedUsers.map((u) => {
                    const matchedWhitelist = db.whitelist.find((w) => w.email.toLowerCase() === u.email.toLowerCase())
                    const displayId = u.idNumber || matchedWhitelist?.idNumber || '—'

                    return (
                      <tr key={u.id} className="hover:bg-brand-50/40">
                        {/* ID Number */}
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <span className="font-mono text-xs font-bold text-ink-900 bg-ink-100/80 px-2.5 py-1 rounded-md ring-1 ring-inset ring-ink-200">
                            {displayId}
                          </span>
                        </td>

                        {/* Name & Department */}
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-ink-900">{u.name}</div>
                          <div className="mt-0.5 text-xs text-ink-500">{u.department}</div>
                        </td>

                        {/* Role & Unit */}
                        <td className="px-5 py-3.5 text-ink-700">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-ink-800">{ROLE_LABEL[u.role]}</span>
                            {(u.origin || u.role === 'ids_principal') && (
                              <Badge tone={(u.origin ?? (u.role === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : 'CESS')) === 'IDS' ? 'ids' : 'brand'} dot={false}>
                                {formatUnitLabel(u.origin ?? (u.role === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : undefined))}
                              </Badge>
                            )}
                          </div>
                        </td>

                        {/* University Email */}
                        <td className="px-5 py-3.5 font-mono text-xs text-ink-600">{u.email}</td>

                        {/* Status */}
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          {u.active ? <Badge tone="success">Active</Badge> : <Badge tone="danger">Deactivated</Badge>}
                        </td>

                        {/* Actions */}
                        <td className="px-5 py-3.5 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-2">
                            <Button size="sm" variant="ghost" icon={Edit3} onClick={() => openEditUser(u)}>
                              Edit / Role
                            </Button>
                            {u.id !== currentUser.id && (
                              <>
                                <Button
                                  size="sm"
                                  variant={u.active ? 'danger-soft' : 'secondary'}
                                  onClick={() => handleToggleUser(u.id, u.active)}
                                  icon={u.active ? UserX : UserCheck}
                                >
                                  {u.active ? 'Deactivate' : 'Activate'}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setDeleteUserTarget(u)}
                                  icon={Trash2}
                                  className="text-danger-700 hover:bg-danger-50 hover:text-danger-800"
                                >
                                  Remove
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
          <Pagination
            currentPage={validUserPage}
            totalItems={filteredUsers.length}
            pageSize={userPageSize}
            onPageChange={setUserPage}
            onPageSizeChange={(size) => {
              setUserPageSize(size)
              setUserPage(1)
            }}
            itemLabel="accounts"
          />
        </Card>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: MASTERLIST & WHITELIST IMPORT                                      */}
      {/* ========================================================================= */}
      {activeTab === 'masterlist' && (
        <div className="space-y-6">
          {/* Upload Card */}
          <Card>
            <CardHeader
              icon={UploadCloud}
              title="Import Official Semester Masterlist (CSV)"
              description="Upload a CSV roster of enrolled students or faculty. The preview below shows the rows DocuFlow will validate and import. Whitelisted individuals can activate their accounts using Forgot Password and their university email."
            />
            <div className="p-6 space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink-800">Masterlist Type</label>
                  <Select
                    value={importTargetRole}
                    onChange={(e) => setImportTargetRole(e.target.value as 'student' | 'faculty')}
                    className="h-10 text-sm"
                  >
                    <option value="student">Enrolled Students Masterlist</option>
                    <option value="faculty">Faculty & Academic Staff Roster</option>
                  </Select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink-800">Academic Term</label>
                  <input
                    type="text"
                    value={importTerm}
                    onChange={(e) => setImportTerm(e.target.value)}
                    placeholder="e.g. 1st Sem AY 2026-2027"
                    className="h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-800 focus:border-brand-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-col justify-end">
                  <label className="mb-1 block text-xs font-semibold text-ink-700">Blank CSV Templates (Up to 10-Digit IDs)</label>
                  <div className="flex gap-2">
                    {importTargetRole === 'student' ? (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={Download}
                          onClick={() => handleDownloadTemplate('cess_student')}
                          className="flex-1 text-xs"
                          title="Download blank CESS College Students CSV"
                        >
                          CESS Students
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={Download}
                          onClick={() => handleDownloadTemplate('ids_student')}
                          className="flex-1 text-xs"
                          title="Download blank IDS High School Students CSV"
                        >
                          IDS Students
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={Download}
                        onClick={() => handleDownloadTemplate('faculty')}
                        className="w-full text-xs"
                        title="Download blank Faculty & Staff CSV"
                      >
                        Faculty Roster CSV
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* Upload Dropzone */}
              <div className="rounded-xl border-2 border-dashed border-ink-200 bg-ink-50/40 p-6 text-center hover:border-brand-400 hover:bg-brand-50/20 transition-all">
                <input
                  type="file"
                  id="masterlist-upload"
                  accept=".csv,.txt"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <label htmlFor="masterlist-upload" className="cursor-pointer">
                  <UploadCloud className="mx-auto size-9 text-brand-600 mb-2" />
                  <p className="text-sm font-semibold text-ink-800">
                    {fileName ? `Selected: ${fileName}` : 'Click to select or drag & drop semester CSV file'}
                  </p>
                  <p className="mt-1 text-xs text-ink-500">
                    Expected columns: ID Number (up to 10 numeric digits), Full Name, Institutional Email (@msunaawan.edu.ph), Department, Unit (CESS or IDS)
                  </p>
                  <div className="mt-3 flex items-center justify-center gap-3 text-xs text-brand-700">
                    <span className="text-ink-400">Download templates:</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault()
                        handleDownloadTemplate('cess_student')
                      }}
                      className="underline hover:text-brand-900 font-medium"
                    >
                      CESS Students
                    </button>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault()
                        handleDownloadTemplate('ids_student')
                      }}
                      className="underline hover:text-brand-900 font-medium"
                    >
                      IDS Students
                    </button>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault()
                        handleDownloadTemplate('faculty')
                      }}
                      className="underline hover:text-brand-900 font-medium"
                    >
                      Faculty Roster
                    </button>
                  </div>
                </label>
              </div>

              {/* Parsed Rows Preview */}
              {parsedRows.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-bold text-ink-900">
                        File Preview ({parsedRows.filter((r) => r.valid).length} valid of {parsedRows.length} rows)
                      </h4>
                      <p className="text-xs text-ink-500">
                        Review the records below before committing them to the official whitelist.
                      </p>
                    </div>
                    <Button
                      onClick={handleCommitImport}
                      loading={importBusy}
                      icon={CheckCircle2}
                      disabled={parsedRows.filter((r) => r.valid).length === 0}
                    >
                      Confirm & Import to Whitelist
                    </Button>
                  </div>

                  <div className="max-h-60 overflow-auto rounded-lg border border-ink-200 bg-white">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-ink-50 sticky top-0 border-b border-ink-200 font-semibold text-ink-600">
                        <tr>
                          <th className="px-4 py-2">ID Number</th>
                          <th className="px-4 py-2">Full Name</th>
                          <th className="px-4 py-2">Email</th>
                          <th className="px-4 py-2">Department</th>
                          <th className="px-4 py-2">Unit</th>
                          <th className="px-4 py-2">Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ink-100">
                        {parsedRows.map((r, idx) => (
                          <tr key={idx} className={r.valid ? '' : 'bg-danger-50/40'}>
                            <td className="px-4 py-2 font-mono">{r.idNumber}</td>
                            <td className="px-4 py-2 font-medium text-ink-900">{r.name}</td>
                            <td className="px-4 py-2 font-mono">{r.email}</td>
                            <td className="px-4 py-2 text-ink-700">{r.department}</td>
                            <td className="px-4 py-2">
                              <Badge tone="neutral">{r.origin}</Badge>
                            </td>
                            <td className="px-4 py-2">
                              {r.valid ? (
                                <Badge tone="success">Ready</Badge>
                              ) : (
                                <Badge tone="danger">{r.error || 'Invalid'}</Badge>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </Card>

          {/* Current Whitelist Table */}
          <Card>
            <CardHeader
              icon={FileSpreadsheet}
              title="Current Whitelisted Individuals"
              description="Pre-authorized institutional records that activate automatically when the student or faculty member signs up."
            />

            {/* Standardized Search & Filter Bar */}
            <SearchFilterBar
              variant="embedded"
              hasActiveFilters={Boolean(whitelistSearch.trim() || whitelistRoleFilter !== 'all' || whitelistTermFilter !== 'all')}
              onReset={() => {
                setWhitelistSearch('')
                setWhitelistRoleFilter('all')
                setWhitelistTermFilter('all')
              }}
            >
              <FilterSearchInput
                label="Search"
                placeholder="Search by ID, name, email…"
                value={whitelistSearch}
                onChange={setWhitelistSearch}
              />
              <FilterSelectField
                label="Role"
                size="sm"
                value={whitelistRoleFilter}
                onChange={setWhitelistRoleFilter}
              >
                <option value="all">All Roles</option>
                <option value="student">Students</option>
                <option value="faculty">Faculty</option>
              </FilterSelectField>
              <FilterSelectField
                label="Academic Term"
                value={whitelistTermFilter}
                onChange={setWhitelistTermFilter}
                aria-label="Filter whitelist by academic term"
              >
                <option value="all">All Academic Terms</option>
                {whitelistTerms.map((term) => (
                  <option key={term} value={term}>{term}</option>
                ))}
              </FilterSelectField>
            </SearchFilterBar>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-ink-100 text-xs font-semibold uppercase tracking-wider text-ink-500">
                    <th className="px-5 py-3.5 min-w-[140px]">ID Number</th>
                    <th className="px-5 py-3.5 min-w-[200px]">Name & Department</th>
                    <th className="px-5 py-3.5 min-w-[140px]">Role & Unit</th>
                    <th className="px-5 py-3.5 min-w-[180px]">Institutional Email</th>
                    <th className="px-5 py-3.5 min-w-[140px]">Term</th>
                    <th className="px-5 py-3.5 min-w-[140px]">Status</th>
                    <th className="sticky right-0 z-10 min-w-[88px] bg-white px-4 py-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {filteredWhitelist.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-xs text-ink-500">
                        No whitelist entries found. Import an official CSV masterlist above to get started.
                      </td>
                    </tr>
                  ) : (
                    paginatedWhitelist.map((w) => (
                      <tr key={w.id} className="hover:bg-brand-50/40">
                        <td className="px-5 py-3.5 font-mono text-xs font-semibold text-ink-800">{w.idNumber}</td>
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-ink-900">{w.name}</div>
                          <div className="text-xs text-ink-500">{w.department}</div>
                        </td>
                        <td className="px-5 py-3.5 text-ink-700">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-xs text-ink-900">{ROLE_LABEL[w.role]}</span>
                            {(w.origin || w.role === 'ids_principal') && (
                              <Badge tone={(w.origin ?? (w.role === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : 'CESS')) === 'IDS' ? 'ids' : 'neutral'}>
                                {formatUnitLabel(w.origin ?? (w.role === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : undefined))}
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-ink-600">{w.email}</td>
                        <td className="px-5 py-3.5 text-xs text-ink-600">{w.term}</td>
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          {w.status === 'activated' ? (
                            <Badge tone="success">Activated (Signed In)</Badge>
                          ) : (
                            <Badge tone="neutral">Pre-Registered</Badge>
                          )}
                        </td>
                        <td className="sticky right-0 bg-white px-4 py-3.5 text-right whitespace-nowrap shadow-[-8px_0_12px_-12px_rgba(15,23,42,0.45)]">
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Trash2}
                            onClick={() => handleOpenDeleteWhitelist(w)}
                            aria-label={`Remove ${w.name}`}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination
              currentPage={validWhitelistPage}
              totalItems={filteredWhitelist.length}
              pageSize={whitelistPageSize}
              onPageChange={setWhitelistPage}
              onPageSizeChange={(size) => {
                setWhitelistPageSize(size)
                setWhitelistPage(1)
              }}
              itemLabel="whitelist entries"
              className="mt-2 rounded-b-xl px-4 py-4 sm:px-6"
            />
          </Card>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: PENDING VERIFICATIONS (UNLISTED APPLICANTS)                        */}
      {/* ========================================================================= */}
      {activeTab === 'pending' && (
        <Card>
          <CardHeader
            icon={ShieldAlert}
            title="Pending Account Verifications"
            description="Students, transferees, or new faculty members whose emails were not in the imported semester masterlist and require manual review."
          />

          {pendingRegistrations.length === 0 ? (
            <div className="p-8">
              <EmptyState icon={CheckCircle2} title="All Registrations Verified">
                There are currently no pending account registration requests for College Secretary review.
              </EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-ink-100 text-xs font-semibold uppercase tracking-wider text-ink-500">
                    <th className="px-5 py-3.5 min-w-[200px]">Applicant & Submitted ID</th>
                    <th className="px-5 py-3.5 min-w-[180px]">Requested Role & Unit</th>
                    <th className="px-5 py-3.5 min-w-[200px]">Institutional Email</th>
                    <th className="px-5 py-3.5 min-w-[140px]">Date Submitted</th>
                    <th className="px-5 py-3.5 min-w-[200px] text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {pendingRegistrations.map((p) => (
                    <tr key={p.id} className="hover:bg-warning-50/30">
                      <td className="px-5 py-4">
                        <div className="font-semibold text-ink-900">{p.name}</div>
                        <div className="mt-0.5 font-mono text-xs text-ink-500">
                          {p.idNumber ? `ID: ${p.idNumber}` : 'No ID specified'}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-ink-700">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink-800">{ROLE_LABEL[p.requestedRole]}</span>
                          {(p.origin || p.requestedRole === 'ids_principal') && (
                            <Badge tone={(p.origin ?? (p.requestedRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : 'CESS')) === 'IDS' ? 'ids' : 'neutral'}>
                              {formatUnitLabel(p.origin ?? (p.requestedRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : undefined))}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-ink-500">{p.department}</div>
                      </td>
                      <td className="px-5 py-4 font-mono text-xs text-ink-600">{p.email}</td>
                      <td className="px-5 py-4 text-xs text-ink-500 whitespace-nowrap">
                        {p.submittedAt ? formatDate(p.submittedAt) : 'Date unavailable'}
                      </td>
                      <td className="px-5 py-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          <Button size="sm" icon={UserCheck} onClick={() => openApproveModal(p)}>
                            Approve & Activate
                          </Button>
                          <Button size="sm" variant="danger-soft" icon={X} onClick={() => openRejectModal(p)}>
                            Reject
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ========================================================================= */}
      {/* DIALOG: CREATE / EDIT USER ACCOUNT                                        */}
      {/* ========================================================================= */}
      <Dialog
        open={isUserModalOpen}
        onClose={() => setIsUserModalOpen(false)}
        size="lg"
        title={editingUserId ? 'Edit User Account & Role' : 'Add User Account'}
        description="Configure university email, assign official roles, and designate CESS or IDS origin."
        busy={userBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsUserModalOpen(false)} disabled={userBusy}>
              Cancel
            </Button>
            <Button onClick={handleSaveUser} loading={userBusy} icon={Edit3}>
              {editingUserId ? 'Save Account Changes' : 'Create Account'}
            </Button>
          </>
        }
      >
        <form onSubmit={handleSaveUser} className="space-y-5">
          <Field
            label={uRole === 'student' ? 'Student ID Number' : 'Employee ID Number'}
            hint="Official university ID number (up to 10 numeric digits)."
            required
            error={userErrors.idNumber}
          >
            <Input
              inputMode="numeric"
              maxLength={10}
              pattern="\d{1,10}"
              value={uIdNumber}
              onChange={(e) => {
                const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 10)
                setUIdNumber(digitsOnly)
                if (userErrors.idNumber) setUserErrors((prev) => ({ ...prev, idNumber: '' }))
              }}
              placeholder="e.g. 1270635"
              required
            />
          </Field>

          <Field label="Full Name" required error={userErrors.name}>
            <Input
              value={uName}
              onChange={(e) => {
                setUName(e.target.value)
                if (userErrors.name) setUserErrors((prev) => ({ ...prev, name: '' }))
              }}
              placeholder="e.g. Maria Santos or Dr. Jose Cruz"
              required
            />
          </Field>

          <Field label="University Email (@msunaawan.edu.ph)" required error={userErrors.email}>
            <Input
              type="email"
              value={uEmail}
              onChange={(e) => {
                setUEmail(e.target.value)
                if (userErrors.email) setUserErrors((prev) => ({ ...prev, email: '' }))
              }}
              placeholder="username@msunaawan.edu.ph"
              required
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5">
            <Field label="Official Role" required>
              <Select value={uRole} onChange={(e) => handleRoleChange(e.target.value as Role)}>
                {ALL_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            </Field>

            {uRole === 'student' || uRole === 'faculty' || uRole === 'ids_principal' ? (
              <Field
                label="Unit / School"
                hint={
                  uRole === 'ids_principal'
                    ? 'Automatically assigned for IDS Principal.'
                    : 'Designate campus affiliation for document routing.'
                }
                required
              >
                <Select
                  value={uRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : uOrigin}
                  disabled={uRole === 'ids_principal'}
                  onChange={(e) => handleOriginChange(e.target.value as Origin)}
                >
                  <option value="CESS">{UNIT_SCHOOL_LABEL.CESS}</option>
                  <option value="IDS">{UNIT_SCHOOL_LABEL.IDS}</option>
                </Select>
              </Field>
            ) : (
              <div className="flex flex-col justify-end">
                <p className="text-xs text-ink-500 pb-2.5">
                  Administrative officers review submissions across college units.
                </p>
              </div>
            )}
          </div>

          {/* Conditional Dropdowns: Program and Year appear ONLY when Student is selected */}
          {uRole === 'student' ? (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="Department / Degree Program" required error={userErrors.program}>
                <Select
                  value={uProgram}
                  onChange={(e) => {
                    setUProgram(e.target.value)
                    if (userErrors.program) setUserErrors((prev) => ({ ...prev, program: '' }))
                  }}
                >
                  {!(STUDENT_PROGRAMS as readonly string[]).includes(uProgram) && uProgram && (
                    <option value={uProgram}>{uProgram}</option>
                  )}
                  {STUDENT_PROGRAMS.map((program) => (
                    <option key={program} value={program}>
                      {REGISTRATION_DEPARTMENT_LABELS[program] ?? program}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="Year Level" required error={userErrors.year}>
                <Select
                  value={uYear}
                  onChange={(e) => {
                    setUYear(e.target.value)
                    if (userErrors.year) setUserErrors((prev) => ({ ...prev, year: '' }))
                  }}
                >
                  {!STUDENT_YEAR_LEVELS.includes(uYear as any) && uYear && (
                    <option value={uYear}>{uYear}</option>
                  )}
                  <optgroup label="College Year Levels">
                    <option value="1st Year">1st Year</option>
                    <option value="2nd Year">2nd Year</option>
                    <option value="3rd Year">3rd Year</option>
                    <option value="4th Year">4th Year</option>
                  </optgroup>
                  <optgroup label="Basic Education / High School (IDS)">
                    <option value="Grade 7">Grade 7</option>
                    <option value="Grade 8">Grade 8</option>
                    <option value="Grade 9">Grade 9</option>
                    <option value="Grade 10">Grade 10</option>
                    <option value="Grade 11">Grade 11</option>
                    <option value="Grade 12">Grade 12</option>
                  </optgroup>
                </Select>
              </Field>
            </div>
          ) : (
            <Field
              label="Department / Degree Program"
              hint={uRole === 'ids_principal' ? 'Automatically assigned for IDS Principal.' : undefined}
              required
              error={userErrors.department}
            >
              <Input
                value={uRole === 'ids_principal' ? IDS_PRINCIPAL_DEPARTMENT : uDept}
                disabled={uRole === 'ids_principal'}
                readOnly={uRole === 'ids_principal'}
                onChange={(e) => {
                  setUDept(e.target.value)
                  if (userErrors.department) setUserErrors((prev) => ({ ...prev, department: '' }))
                }}
                placeholder="e.g. BSEd English or Department of Secondary and Elementary Education"
                required
              />
            </Field>
          )}

          {/* Conditional Position / Designation: Hidden for Students */}
          {uRole === 'faculty' && (
            <Field
              label="Academic Rank / Plantilla Position"
              hint="Specify official academic rank (e.g. Assistant Professor, Instructor, Teacher III)."
              required
              error={userErrors.position}
            >
              <Input
                value={uPos}
                onChange={(e) => {
                  setUPos(e.target.value)
                  if (userErrors.position) setUserErrors((prev) => ({ ...prev, position: '' }))
                }}
                placeholder="e.g. Assistant Professor, Associate Professor, Instructor, Teacher III"
                required
              />
            </Field>
          )}

          {uRole !== 'student' && uRole !== 'faculty' && (
            <Field
              label="Official Position / Designation"
              hint={`Defaults to "${ROLE_LABEL[uRole]}". Customize if this officer holds a specific academic rank (e.g., Professor II / ${ROLE_LABEL[uRole]}).`}
              optional
            >
              <Input
                value={uPos}
                onChange={(e) => setUPos(e.target.value)}
                placeholder={ROLE_LABEL[uRole]}
              />
            </Field>
          )}

          <Field label="Notification Delivery Preference" hint="User can also change this anytime from their Account Settings.">
            <Select
              value={uNotifPref}
              onChange={(e) => setUNotifPref(e.target.value as NotificationPreference)}
            >
              <option value="both">Both External Email &amp; In-System Bell (Default)</option>
              <option value="email_only">External Email Only (In-System Bell Muted)</option>
              <option value="in_system_only">In-System Bell Only (External Email Muted)</option>
            </Select>
          </Field>

          {!editingUserId && (
            <div className="space-y-3 rounded-xl border border-brand-200/80 bg-brand-50/60 p-4">
              <Field
                label="Initial Password"
                optional
                hint="8 to 64 characters with at least 1 uppercase letter, 1 lowercase letter, and 1 number."
                error={userErrors.password}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={uPassword}
                  onChange={(e) => {
                    setUPassword(e.target.value)
                    if (userErrors.password) setUserErrors((prev) => ({ ...prev, password: '' }))
                  }}
                  placeholder="Leave blank to let the user set their own password"
                />
              </Field>
              <p className="text-xs leading-relaxed text-brand-900">
                {uPassword ? (
                  <>
                    <strong>Direct sign-in:</strong> Share this initial password securely with the user so they can sign in right away (they can change it anytime under <strong>Account Settings</strong>).
                  </>
                ) : (
                  <>
                    <strong>Self-service activation:</strong> If left blank, instruct the user to open <strong>Forgot Password</strong> on the sign-in page with their university email (<code>@msunaawan.edu.ph</code>) to claim their account and set a password.
                  </>
                )}
              </p>
            </div>
          )}
        </form>
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG: APPROVE PENDING REGISTRATION                                      */}
      {/* ========================================================================= */}
      <Dialog
        open={!!approveDialogReg}
        onClose={() => setApproveDialogReg(null)}
        size="lg"
        title="Approve & Activate Account"
        description="Confirm or adjust the assigned role and department before activating this university user."
        busy={approveBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setApproveDialogReg(null)} disabled={approveBusy}>
              Cancel
            </Button>
            <Button onClick={handleConfirmApproval} loading={approveBusy} icon={UserCheck}>
              Confirm Approval
            </Button>
          </>
        }
      >
        {approveDialogReg && (
          <div className="space-y-5">
            <div className="rounded-xl bg-ink-50 p-4 text-xs space-y-1.5 border border-ink-100">
              <div>
                <span className="font-semibold text-ink-700">Applicant: </span>
                <span className="text-ink-900 font-bold">{approveDialogReg.name}</span>
              </div>
              <div>
                <span className="font-semibold text-ink-700">Email: </span>
                <span className="font-mono text-ink-800">{approveDialogReg.email}</span>
              </div>
              {approveDialogReg.idNumber && (
                <div>
                  <span className="font-semibold text-ink-700">Submitted ID: </span>
                  <span className="font-mono text-ink-800">{approveDialogReg.idNumber}</span>
                </div>
              )}
            </div>

            <Field label="Assigned Role">
              <Select value={appRole} onChange={(e) => handleApproveRoleChange(e.target.value as Role)}>
                {ALL_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            </Field>

            <Field
              label="Department / Degree Program"
              hint={appRole === 'ids_principal' ? 'Automatically assigned for IDS Principal.' : undefined}
            >
              <Input
                value={appRole === 'ids_principal' ? IDS_PRINCIPAL_DEPARTMENT : appDept}
                disabled={appRole === 'ids_principal'}
                readOnly={appRole === 'ids_principal'}
                onChange={(e) => setAppDept(e.target.value)}
              />
            </Field>

            {(appRole === 'student' || appRole === 'faculty' || appRole === 'ids_principal') && (
              <Field
                label="Unit / School"
                hint={appRole === 'ids_principal' ? 'Automatically assigned for IDS Principal.' : undefined}
              >
                <Select
                  value={appRole === 'ids_principal' ? IDS_PRINCIPAL_ORIGIN : appOrigin}
                  disabled={appRole === 'ids_principal'}
                  onChange={(e) => setAppOrigin(e.target.value as Origin)}
                >
                  <option value="CESS">{UNIT_SCHOOL_LABEL.CESS}</option>
                  <option value="IDS">{UNIT_SCHOOL_LABEL.IDS}</option>
                </Select>
              </Field>
            )}
          </div>
        )}
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG: REJECT PENDING REGISTRATION                                       */}
      {/* ========================================================================= */}
      <Dialog
        open={!!rejectDialogReg}
        onClose={() => setRejectDialogReg(null)}
        size="md"
        title="Reject Registration"
        description="Provide a reason for invalidating this registration request."
        busy={rejectBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejectDialogReg(null)} disabled={rejectBusy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleConfirmRejection} loading={rejectBusy} icon={X}>
              Reject Registration
            </Button>
          </>
        }
      >
        {rejectDialogReg && (
          <div className="space-y-5">
            <p className="text-xs text-ink-600">
              Rejecting will notify <span className="font-bold">{rejectDialogReg.name}</span> ({rejectDialogReg.email}).
            </p>
            <Field label="Rejection Reason" required error={rejectError}>
              <Input
                value={rejectReason}
                onChange={(e) => {
                  setRejectReason(e.target.value)
                  if (rejectError) setRejectError('')
                }}
                placeholder="e.g. Not enrolled this semester or invalid institutional details"
                required
              />
            </Field>
          </div>
        )}
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG: CONFIRM REMOVE WHITELIST ENTRY                                    */}
      {/* ========================================================================= */}
      <Dialog
        open={!!deleteWhitelistTarget}
        onClose={() => setDeleteWhitelistTarget(null)}
        size="md"
        title="Remove Whitelist Record"
        description="Are you sure you want to remove this individual from the official semester whitelist?"
        busy={deleteWhitelistBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteWhitelistTarget(null)} disabled={deleteWhitelistBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmDeleteWhitelist}
              loading={deleteWhitelistBusy}
              icon={Trash2}
            >
              Remove Record
            </Button>
          </>
        }
      >
        {deleteWhitelistTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-ink-200 bg-ink-50/70 p-3.5 space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink-900 text-sm">{deleteWhitelistTarget.name}</span>
                <Badge tone="neutral">{ROLE_LABEL[deleteWhitelistTarget.role]}</Badge>
              </div>
              <div className="flex items-center gap-2 text-ink-600 font-mono">
                <span>{deleteWhitelistTarget.idNumber}</span>
                <span>•</span>
                <span>{deleteWhitelistTarget.email}</span>
              </div>
              <div className="text-ink-500">
                {deleteWhitelistTarget.department} ({deleteWhitelistTarget.origin ?? 'CESS'})
              </div>
            </div>

            <p className="text-xs text-ink-600 leading-relaxed">
              Removing this record will revoke pre-authorized verification for this individual. They will no longer activate automatically when signing in.
            </p>
          </div>
        )}
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG: CONFIRM REMOVE USER ACCOUNT                                       */}
      {/* ========================================================================= */}
      <Dialog
        open={!!deleteUserTarget}
        onClose={() => setDeleteUserTarget(null)}
        size="md"
        title="Remove User Account"
        description="Remove this account from the Active User Directory and revoke system access."
        busy={deleteUserBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteUserTarget(null)} disabled={deleteUserBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmDeleteUser}
              loading={deleteUserBusy}
              icon={Trash2}
            >
              Remove Account
            </Button>
          </>
        }
      >
        {deleteUserTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-ink-200 bg-ink-50/70 p-3.5 space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink-900 text-sm">{deleteUserTarget.name}</span>
                <Badge tone="neutral">{ROLE_LABEL[deleteUserTarget.role]}</Badge>
              </div>
              <div className="flex items-center gap-2 text-ink-600 font-mono">
                <span>{deleteUserTarget.idNumber || 'No ID'}</span>
                <span>•</span>
                <span>{deleteUserTarget.email}</span>
              </div>
              <div className="text-ink-500">
                {deleteUserTarget.department}
                {deleteUserTarget.origin ? ` (${deleteUserTarget.origin})` : ''}
              </div>
            </div>

            <p className="text-xs text-ink-600 leading-relaxed">
              This will deactivate and remove the account from User Management so it can no longer access CESS DocuFlow.
            </p>
          </div>
        )}
      </Dialog>
    </div>
  )
}
