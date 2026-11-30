import {
  Bell,
  Building2,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  FileText,
  Plus,
  RotateCcw,
  Save,
  Settings2,
  ShieldAlert,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react'
import { useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input, Select, Textarea } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Badge, Button, Card, CardHeader, PageHeader, cn } from '../../components/ui'
import { OFFICE_LABEL, SHORT_OFFICE_LABEL } from '../../content/language'
import { api, useDb } from '../../data/store'
import type { DocumentType, ExternalOfficeItem, OfficeId, Requirement } from '../../data/types'

const REVIEW_OFFICE_CHOICES: OfficeId[] = ['chairperson', 'ids_principal', 'dean', 'ovcaa', 'vcaf', 'chancellor']
const HIGHER_OFFICE_CHOICES: OfficeId[] = ['ovcaa', 'vcaf', 'chancellor']


export function SettingsPage() {
  const user = useUser()
  const db = useDb()
  const toast = useToast()
  const navigate = useNavigate()

  // 1. Reminder days state (REQ-NOT-3)
  const [reminderDays, setReminderDays] = useState(db.settings.reminderEveryDays)

  // 2. Inline processing days state (REQ-WFM-7)
  const [editingTypeDays, setEditingTypeDays] = useState<Record<string, [number, number]>>(
    Object.fromEntries(db.documentTypes.map((t) => [t.id, [...t.processingDays]])),
  )

  // 3. Document Type, Checklist, Route & Template Editor Dialog State (REQ-REQT-1, REQ-REQT-10, REQ-ROUTE-1)
  const [isDocTypeModalOpen, setIsDocTypeModalOpen] = useState(false)
  const [dtDraft, setDtDraft] = useState<DocumentType | null>(null)
  const [dtBusy, setDtBusy] = useState(false)

  // 4. External Offices Editor State (REQ-EXT-1)
  const [extLabel, setExtLabel] = useState('')
  const [extShort, setExtShort] = useState('')
  const [editingExtId, setEditingExtId] = useState<string | null>(null)
  const [extBusy, setExtBusy] = useState(false)
  const [extErrors, setExtErrors] = useState<{ label?: string; short?: string }>({})

  // Confirmation Dialog States
  const [deleteExtTarget, setDeleteExtTarget] = useState<ExternalOfficeItem | null>(null)
  const [deleteExtBusy, setDeleteExtBusy] = useState(false)

  const [isResetDemoModalOpen, setIsResetDemoModalOpen] = useState(false)
  const [resetDemoBusy, setResetDemoBusy] = useState(false)



  // --- Handlers ---

  const handleSaveReminder = async () => {
    try {
      await api.updateReminderDays(user, reminderDays)
      toast.success('Settings Saved', `Pending reminders will be sent every ${reminderDays} days.`)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Update failed.'
      toast.error('Unable to Save', msg)
    }
  }

  const handleSaveProcessingDays = async (typeId: string) => {
    const days = editingTypeDays[typeId]
    if (!days) return
    try {
      await api.updateProcessingDays(user, typeId, days)
      toast.success('Turnaround Time Saved', 'Standard processing days updated for this document type.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Update failed.'
      toast.error('Unable to Save', msg)
    }
  }

  // Document Type Modal Handlers
  const openEditDocType = (t: DocumentType) => {
    setDtDraft({
      ...structuredClone(t),
      cessRoute: t.cessRoute && t.cessRoute.length > 0 ? [...t.cessRoute] : ['chairperson', 'dean'],
      idsRoute: t.idsRoute && t.idsRoute.length > 0 ? [...t.idsRoute] : ['chairperson', 'ids_principal', 'dean'],
    })
    setIsDocTypeModalOpen(true)
  }

  const openNewDocType = () => {
    setDtDraft({
      id: '',
      name: '',
      audience: 'student',
      summary: '',
      templateName: '',
      processingDays: [3, 5],
      cessRoute: ['chairperson', 'dean'],
      idsRoute: ['chairperson', 'ids_principal', 'dean'],
      higherApproval: [],
      requirements: [{ id: `req-${Date.now()}`, label: '', required: true, source: '' }],
    })
    setIsDocTypeModalOpen(true)
  }

  const handleTemplateUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !dtDraft) return
    setDtDraft({ ...dtDraft, templateName: file.name })
    e.target.value = ''
  }

  const handleSaveDocType = async (e: FormEvent) => {
    e.preventDefault()
    if (!dtDraft) return
    setDtBusy(true)
    try {
      const cleanedReqs: Requirement[] = dtDraft.requirements
        .filter((r) => r.label.trim())
        .map((r, i) => ({
          id: r.id || `req-${Date.now()}-${i}`,
          label: r.label.trim(),
          required: r.required,
          source: r.source?.trim() || undefined,
          why: r.why?.trim() || undefined,
        }))
      const saved = await api.saveDocumentType(user, {
        ...dtDraft,
        requirements: cleanedReqs,
      })
      setEditingTypeDays((prev) => ({ ...prev, [saved.id]: [...saved.processingDays] }))
      toast.success(
        'Document Type Saved',
        `Updated checklist, template, and routing rules for ${saved.name}.`,
      )
      setIsDocTypeModalOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to save document type.'
      toast.error('Save Failed', msg)
    } finally {
      setDtBusy(false)
    }
  }

  // External Office Handlers
  const handleSaveExternalOffice = async (e: FormEvent) => {
    e.preventDefault()
    const errs: { label?: string; short?: string } = {}
    if (!extLabel.trim()) {
      errs.label = 'Please enter the full office name.'
    }
    if (!extShort.trim()) {
      errs.short = 'Please enter a short label or code.'
    }
    if (Object.keys(errs).length > 0) {
      setExtErrors(errs)
      toast.error('Validation Error', Object.values(errs)[0])
      return
    }

    setExtErrors({})
    setExtBusy(true)
    try {
      await api.saveExternalOffice(user, {
        id: editingExtId ?? '',
        label: extLabel,
        shortLabel: extShort,
      })
      toast.success(
        editingExtId ? 'External Office Updated' : 'External Office Added',
        `Saved ${extShort || extLabel} in external office list.`,
      )
      setEditingExtId(null)
      setExtLabel('')
      setExtShort('')
      setExtErrors({})
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to save external office.'
      toast.error('Save Failed', msg)
    } finally {
      setExtBusy(false)
    }
  }

  const handleEditExternal = (item: ExternalOfficeItem) => {
    setEditingExtId(item.id)
    setExtLabel(item.label)
    setExtShort(item.shortLabel)
    setExtErrors({})
  }

  const handleOpenDeleteExternal = (item: ExternalOfficeItem) => {
    setDeleteExtTarget(item)
  }

  const handleConfirmDeleteExternal = async () => {
    if (!deleteExtTarget) return
    setDeleteExtBusy(true)
    try {
      await api.deleteExternalOffice(user, deleteExtTarget.id)
      toast.info('External Office Removed', `${deleteExtTarget.shortLabel} was removed from external offices.`)
      setDeleteExtTarget(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to remove external office.'
      toast.error('Remove Failed', msg)
    } finally {
      setDeleteExtBusy(false)
    }
  }

  const handleOpenResetDemo = () => {
    setIsResetDemoModalOpen(true)
  }

  const handleConfirmResetDemo = async () => {
    setResetDemoBusy(true)
    try {
      await api.resetDemo()
      toast.info('Demo Reset', 'All sample documents, accounts, and notices have been restored to initial state.')
      setIsResetDemoModalOpen(false)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to reset demo.'
      toast.error('Reset Failed', msg)
    } finally {
      setResetDemoBusy(false)
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="System Administrator Controls (College Secretary)"
        title="System Settings & Configuration"
        description="Manage document types, required checklists, downloadable templates, CESS/IDS routes, turnaround times, external offices, reminder intervals, and user accounts without changing code."
      />

      {/* 1. Document Types, Checklists, Templates, Routes & Turnaround Times */}
      <Card>
        <CardHeader
          icon={Clock}
          title="Document Types, Checklists, Templates, Routes & Turnaround Times"
          description="Configure required forms, upload official templates, edit CESS and IDS routes, and set standard processing times from the CESS Manual of Operations."
          action={
            <Button size="sm" icon={Plus} onClick={openNewDocType}>
              Add Document Type
            </Button>
          }
        />
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-ink-100 text-xs font-semibold uppercase tracking-wider text-ink-500">
                <th className="px-5 py-3.5 min-w-[220px]">Document Type & Template</th>
                <th className="px-5 py-3.5 min-w-[120px]">Audience</th>
                <th className="px-5 py-3.5 min-w-[280px]">Checklist & Route</th>
                <th className="px-5 py-3.5 min-w-[180px]">Min / Max Days</th>
                <th className="px-5 py-3.5 min-w-[260px] text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {db.documentTypes.map((t) => {
                const days = editingTypeDays[t.id] || t.processingDays
                const reqCount = t.requirements.filter((r) => r.required).length
                const optCount = t.requirements.filter((r) => !r.required).length
                const allReqsSummary = t.requirements
                  .map((r) => `${r.label} (${r.required ? 'Required' : 'Optional'})`)
                  .join('\n• ')
                const cessFull = (t.cessRoute ?? ['chairperson', 'dean']).map((o) => OFFICE_LABEL[o]).join(' → ')
                const idsFull = (t.idsRoute ?? ['chairperson', 'ids_principal', 'dean']).map((o) => OFFICE_LABEL[o]).join(' → ')
                const cessShort = (t.cessRoute ?? ['chairperson', 'dean']).map((o) => SHORT_OFFICE_LABEL[o] ?? OFFICE_LABEL[o]).join(' → ')
                const idsShort = (t.idsRoute ?? ['chairperson', 'ids_principal', 'dean']).map((o) => SHORT_OFFICE_LABEL[o] ?? OFFICE_LABEL[o]).join(' → ')
                return (
                  <tr key={t.id} className="hover:bg-brand-50/50">
                    <td className="px-5 py-4">
                      <p className="font-semibold text-ink-900">{t.name}</p>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-500">
                        <FileText className="size-3.5 text-brand-600" />
                        {t.templateName || 'Default template'}
                      </p>
                    </td>
                    <td className="px-5 py-4 capitalize text-ink-600 font-medium">{t.audience}</td>
                    <td className="max-w-[340px] px-5 py-4 text-xs text-ink-600">
                      <div className="space-y-2">
                        {/* Summary Badges for Checklist */}
                        <div
                          className="flex flex-wrap items-center gap-1.5"
                          title={`Checklist Requirements (${t.requirements.length}):\n• ${allReqsSummary}`}
                        >
                          <span className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200/80">
                            <CheckSquare className="size-3 text-brand-600 shrink-0" />
                            <span>{reqCount} Required</span>
                          </span>
                          {optCount > 0 && (
                            <span className="inline-flex items-center rounded-md bg-ink-100/70 px-1.5 py-0.5 text-xs font-medium text-ink-600">
                              {optCount} Optional
                            </span>
                          )}
                          <span className="text-2xs text-ink-400 cursor-help" title={`Checklist Requirements (${t.requirements.length}):\n• ${allReqsSummary}`}>
                            ({t.requirements.length} file{t.requirements.length === 1 ? '' : 's'})
                          </span>
                        </div>

                        {/* Concise Route Flow */}
                        <div className="space-y-1 pt-1.5 border-t border-ink-100 text-xs">
                          <div className="flex items-center gap-1.5 text-ink-700" title={`CESS Route: ${cessFull}`}>
                            <span className="font-bold text-[10px] tracking-wide uppercase text-brand-700 bg-brand-50 px-1 rounded ring-1 ring-inset ring-brand-200/60 shrink-0">
                              CESS
                            </span>
                            <span className="font-medium text-ink-800">{cessShort}</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-ink-700" title={`IDS Route: ${idsFull}`}>
                            <span className="font-bold text-[10px] tracking-wide uppercase text-warning-800 bg-warning-50 px-1 rounded ring-1 ring-inset ring-warning-200/60 shrink-0">
                              IDS
                            </span>
                            <span className="font-medium text-ink-800">{idsShort}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-4 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={1}
                          value={days[0]}
                          onChange={(e) =>
                            setEditingTypeDays((prev) => ({
                              ...prev,
                              [t.id]: [parseInt(e.target.value) || 1, days[1]],
                            }))
                          }
                          className="h-8.5 w-16 px-2.5 text-xs text-center"
                          aria-label={`Minimum days for ${t.name}`}
                        />
                        <span className="text-xs font-medium text-ink-400">to</span>
                        <Input
                          type="number"
                          min={days[0]}
                          value={days[1]}
                          onChange={(e) =>
                            setEditingTypeDays((prev) => ({
                              ...prev,
                              [t.id]: [days[0], parseInt(e.target.value) || days[0]],
                            }))
                          }
                          className="h-8.5 w-16 px-2.5 text-xs text-center"
                          aria-label={`Maximum days for ${t.name}`}
                        />
                      </div>
                    </td>
                    <td className="px-5 py-4 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Settings2}
                          onClick={() => openEditDocType(t)}
                        >
                          Checklist, Route & Template
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => handleSaveProcessingDays(t.id)}
                        >
                          Save Days
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 2. Automated Reminders Configuration */}
      <Card>
        <CardHeader
          icon={Bell}
          title="Automated Follow-up Reminders"
          description="Interval for sending automated reminders to reviewing offices holding pending documents, and progress updates to requesters."
        />
        <div className="p-6">
          <div className="flex max-w-lg flex-wrap items-end gap-4">
            <Field
              label="Send reminder & requester update every"
              hint="The College Secretary requested 3 days on October 16, 2026."
              className="flex-1"
            >
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  max={14}
                  value={reminderDays}
                  onChange={(e) => setReminderDays(parseInt(e.target.value) || 3)}
                  className="w-24"
                />
                <span className="text-sm font-semibold text-ink-700">days</span>
              </div>
            </Field>
            <Button onClick={handleSaveReminder} icon={Save}>
              Save Reminder Interval
            </Button>
          </div>
        </div>
      </Card>

      {/* 3. External University Offices Management */}
      <Card>
        <CardHeader
          icon={Building2}
          title="External University Offices"
          description="Manage the list of external university offices (such as HRMO, Registrar, and Budget & Accounting) to which the College Secretary records transfers."
        />
        <div className="p-6">
          <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
            <ul className="divide-y divide-ink-100 rounded-xl ring-1 ring-ink-100">
              {db.externalOffices.map((ext) => (
                <li key={ext.id} className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-sm">
                  <div>
                    <p className="font-semibold text-ink-900">{ext.label}</p>
                    <p className="text-xs text-ink-500">Short badge label: {ext.shortLabel}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" variant="ghost" icon={Edit3} onClick={() => handleEditExternal(ext)}>
                      Edit
                    </Button>
                    {db.externalOffices.length > 1 && (
                      <Button
                        size="sm"
                        variant="danger-soft"
                        icon={Trash2}
                        onClick={() => handleOpenDeleteExternal(ext)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>

            <form onSubmit={handleSaveExternalOffice} className="space-y-3 rounded-xl bg-ink-50/50 p-4 ring-1 ring-inset ring-ink-100">
              <p className="text-xs font-bold uppercase tracking-wider text-ink-600">
                {editingExtId ? 'Edit External Office' : 'Add External Office'}
              </p>
              <Field label="Full Office Name" required error={extErrors.label}>
                <Input
                  type="text"
                  value={extLabel}
                  onChange={(e) => {
                    setExtLabel(e.target.value)
                    if (extErrors.label) setExtErrors((p) => ({ ...p, label: undefined }))
                  }}
                  placeholder="e.g. Cashier's Office"
                />
              </Field>
              <Field label="Short Label" required error={extErrors.short}>
                <Input
                  type="text"
                  value={extShort}
                  onChange={(e) => {
                    setExtShort(e.target.value)
                    if (extErrors.short) setExtErrors((p) => ({ ...p, short: undefined }))
                  }}
                  placeholder="e.g. Cashier"
                />
              </Field>
              <div className="flex items-center gap-2 pt-1">
                <Button type="submit" size="sm" loading={extBusy} icon={Save}>
                  {editingExtId ? 'Update Office' : 'Add Office'}
                </Button>
                {editingExtId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setEditingExtId(null)
                      setExtLabel('')
                      setExtShort('')
                      setExtErrors({})
                    }}
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </div>
        </div>
      </Card>

      {/* 4. User Accounts & Masterlist Migration Link Card */}
      <Card className="border-brand-200 bg-brand-50/20">
        <CardHeader
          icon={Users}
          title="User Accounts, Roles & Semester Masterlists"
          description="Manage all student and faculty accounts, semester CSV/Excel masterlist imports, and pending account approvals in the dedicated User Management module."
          action={
            <Button size="sm" icon={Users} onClick={() => navigate('/app/users')}>
              Open User Management
            </Button>
          }
        />
        <div className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink-900">
                {db.users.length} University Accounts · {(db.whitelist ?? []).length} Whitelisted Records · {(db.pendingRegistrations ?? []).filter((p) => p.status === 'pending').length} Pending Verifications
              </p>
              <p className="text-xs text-ink-600">
                Bulk imports for student enrollment rosters, faculty records, automated role assignments, and instant whitelist matching have moved to the dedicated module.
              </p>
            </div>
            <Button variant="secondary" onClick={() => navigate('/app/users')}>
              Go to User Management &rarr;
            </Button>
          </div>
        </div>
      </Card>

      {/* 5. Prototype Demo Reset */}
      <Card className="border-danger-200 bg-danger-50/20">
        <CardHeader
          icon={ShieldAlert}
          title="Prototype Reset"
          description="Reset database back to the initial sample seed."
        />
        <div className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-md text-xs text-ink-600">
              This will reload all fictional users, documents, notification logs, and test workflows.
            </p>
            <Button variant="danger-soft" onClick={handleOpenResetDemo} icon={RotateCcw}>
              Reset Sample Data
            </Button>
          </div>
        </div>
      </Card>

      {/* ========================================================================= */}
      {/* DIALOG 1: Document Type, Checklist, Route & Template Editor               */}
      {/* ========================================================================= */}
      <Dialog
        open={isDocTypeModalOpen}
        onClose={() => setIsDocTypeModalOpen(false)}
        size="xl"
        title={dtDraft?.id ? `Configure ${dtDraft.name}` : 'Add New Document Type'}
        description="Edit required forms and attachments, upload or replace the blank template, and configure the CESS and IDS approval routes."
        busy={dtBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsDocTypeModalOpen(false)} disabled={dtBusy}>
              Cancel
            </Button>
            <Button onClick={handleSaveDocType} loading={dtBusy} icon={Save}>
              Save Document Type Configuration
            </Button>
          </>
        }
      >
        {dtDraft && (
          <form className="space-y-6">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Document Type Name" required>
                <Input
                  type="text"
                  value={dtDraft.name}
                  onChange={(e) => setDtDraft({ ...dtDraft, name: e.target.value })}
                  placeholder="e.g. Travel Order"
                />
              </Field>
              <Field label="Requester Audience" hint="Specify whether this document is submitted by students or faculty." required>
                <Select
                  value={dtDraft.audience}
                  onChange={(e) => setDtDraft({ ...dtDraft, audience: e.target.value as 'student' | 'faculty' })}
                >
                  <option value="student">Student</option>
                  <option value="faculty">Faculty (CESS & IDS)</option>
                </Select>
              </Field>
            </div>

            <Field label="Short Description / Summary" required>
              <Textarea
                rows={2}
                value={dtDraft.summary}
                onChange={(e) => setDtDraft({ ...dtDraft, summary: e.target.value })}
                placeholder="Explain when a student or faculty member uses this document..."
              />
            </Field>

            {/* Template Upload / Replacement */}
            <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-brand-800">
                Downloadable Form Template
              </p>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-[200px] flex-1">
                  <Input
                    type="text"
                    value={dtDraft.templateName ?? ''}
                    onChange={(e) => setDtDraft({ ...dtDraft, templateName: e.target.value })}
                    placeholder="Template file name (e.g. MSUN_Travel_Order_Template.pdf)"
                    className="h-9 text-xs"
                  />
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-brand-700 shadow-xs ring-1 ring-brand-200 hover:bg-brand-50">
                  <UploadCloud className="size-3.5" /> Upload / Replace Template
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx"
                    className="sr-only"
                    onChange={handleTemplateUpload}
                  />
                </label>
              </div>
            </div>

            {/* Origin-Based Routes Configuration */}
            <div className="space-y-3.5 rounded-xl border border-ink-200/90 bg-ink-50/40 p-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-ink-800">
                  Origin-Based Approval Routes
                </p>
                <p className="mt-0.5 text-xs text-ink-500">
                  Configure sequential review pipelines for CESS College Departments and the Integrated Developmental School (IDS).
                </p>
              </div>

              {/* CESS Route Card */}
              <div className="rounded-xl border border-brand-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-ink-100">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-brand-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-800">
                      CESS Route
                    </span>
                    <span className="text-xs font-semibold text-ink-800">
                      College Academic Departments
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDtDraft({ ...dtDraft, cessRoute: ['chairperson', 'dean'] })}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold text-ink-500 hover:bg-ink-100 hover:text-ink-800 transition cursor-pointer"
                    title="Reset to default route (Chairperson → Dean)"
                  >
                    <RotateCcw className="size-3 text-ink-400" />
                    <span>Reset to Default</span>
                  </button>
                </div>

                {/* Pipeline visual stepper */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {/* Step 1: Secretary Check */}
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-ink-50/80 px-2.5 py-1.5 text-xs font-medium text-ink-700 shadow-2xs">
                    <span className="flex size-4 items-center justify-center rounded-full bg-ink-200 text-[10px] font-bold text-ink-700">1</span>
                    <span>Secretary Check</span>
                  </div>

                  <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />

                  {/* Dynamic review steps */}
                  {(dtDraft.cessRoute ?? []).map((off, idx) => (
                    <div key={`cess-${idx}`} className="flex items-center gap-2">
                      <div className="group inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50/70 px-2.5 py-1.5 text-xs font-semibold text-brand-900 shadow-2xs transition hover:bg-brand-100/70">
                        <span className="flex size-4 items-center justify-center rounded-full bg-brand-200/80 text-[10px] font-bold text-brand-800">
                          {idx + 2}
                        </span>
                        <span>{OFFICE_LABEL[off]}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDtDraft({
                              ...dtDraft,
                              cessRoute: (dtDraft.cessRoute ?? []).filter((_, i) => i !== idx),
                            })
                          }
                          className="ml-0.5 rounded p-0.5 text-brand-500 hover:bg-danger-100 hover:text-danger-700 transition cursor-pointer"
                          title={`Remove ${OFFICE_LABEL[off]}`}
                          aria-label={`Remove step ${OFFICE_LABEL[off]}`}
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                      <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />
                    </div>
                  ))}

                  {/* Add Step Dropdown Pill */}
                  <div className="relative inline-flex items-center">
                    <select
                      value=""
                      onChange={(e) => {
                        if (!e.target.value) return
                        setDtDraft({
                          ...dtDraft,
                          cessRoute: [...(dtDraft.cessRoute ?? []), e.target.value as OfficeId],
                        })
                      }}
                      className="h-8 appearance-none rounded-lg border border-dashed border-brand-300 bg-white pl-2.5 pr-6 text-xs font-semibold text-brand-700 shadow-2xs hover:border-brand-500 hover:bg-brand-50/50 cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-500 transition"
                      title="Add a reviewing office"
                    >
                      <option value="">+ Add Step…</option>
                      {REVIEW_OFFICE_CHOICES.map((o) => (
                        <option key={o} value={o}>
                          {OFFICE_LABEL[o]}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 size-3 text-brand-600" />
                  </div>

                  <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />

                  {/* End: Release */}
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 shadow-2xs">
                    <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0" />
                    <span>Signed & Released</span>
                  </div>
                </div>
              </div>

              {/* IDS Route Card */}
              <div className="rounded-xl border border-warning-200/80 bg-white p-3.5 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-ink-100">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-warning-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-warning-900">
                      IDS Route
                    </span>
                    <span className="text-xs font-semibold text-ink-800">
                      Integrated Developmental School
                    </span>
                  </div>

                  {/* Preset Segmented Switcher */}
                  <div className="flex items-center gap-1 rounded-lg bg-ink-100/70 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        setDtDraft({ ...dtDraft, idsRoute: ['chairperson', 'ids_principal', 'dean'] })
                      }
                      className={cn(
                        'rounded-md px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer',
                        JSON.stringify(dtDraft.idsRoute) === JSON.stringify(['chairperson', 'ids_principal', 'dean'])
                          ? 'bg-white text-ink-900 shadow-2xs'
                          : 'text-ink-600 hover:text-ink-900'
                      )}
                    >
                      Standard (1 Principal Review)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDtDraft({
                          ...dtDraft,
                          idsRoute: ['ids_principal', 'chairperson', 'ids_principal', 'dean'],
                        })
                      }
                      className={cn(
                        'rounded-md px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer',
                        JSON.stringify(dtDraft.idsRoute) === JSON.stringify(['ids_principal', 'chairperson', 'ids_principal', 'dean'])
                          ? 'bg-white text-ink-900 shadow-2xs'
                          : 'text-ink-600 hover:text-ink-900'
                      )}
                    >
                      2-Stage Principal Review
                    </button>
                  </div>
                </div>

                {/* Pipeline visual stepper */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {/* Step 1: Secretary Check */}
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-ink-50/80 px-2.5 py-1.5 text-xs font-medium text-ink-700 shadow-2xs">
                    <span className="flex size-4 items-center justify-center rounded-full bg-ink-200 text-[10px] font-bold text-ink-700">1</span>
                    <span>Secretary Check</span>
                  </div>

                  <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />

                  {/* Dynamic review steps */}
                  {(dtDraft.idsRoute ?? []).map((off, idx) => (
                    <div key={`ids-${idx}`} className="flex items-center gap-2">
                      <div className="group inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50/70 px-2.5 py-1.5 text-xs font-semibold text-brand-900 shadow-2xs transition hover:bg-brand-100/70">
                        <span className="flex size-4 items-center justify-center rounded-full bg-brand-200/80 text-[10px] font-bold text-brand-800">
                          {idx + 2}
                        </span>
                        <span>{OFFICE_LABEL[off]}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDtDraft({
                              ...dtDraft,
                              idsRoute: (dtDraft.idsRoute ?? []).filter((_, i) => i !== idx),
                            })
                          }
                          className="ml-0.5 rounded p-0.5 text-brand-500 hover:bg-danger-100 hover:text-danger-700 transition cursor-pointer"
                          title={`Remove ${OFFICE_LABEL[off]}`}
                          aria-label={`Remove step ${OFFICE_LABEL[off]}`}
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                      <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />
                    </div>
                  ))}

                  {/* Add Step Dropdown Pill */}
                  <div className="relative inline-flex items-center">
                    <select
                      value=""
                      onChange={(e) => {
                        if (!e.target.value) return
                        setDtDraft({
                          ...dtDraft,
                          idsRoute: [...(dtDraft.idsRoute ?? []), e.target.value as OfficeId],
                        })
                      }}
                      className="h-8 appearance-none rounded-lg border border-dashed border-warning-300 bg-white pl-2.5 pr-6 text-xs font-semibold text-warning-800 shadow-2xs hover:border-warning-500 hover:bg-warning-50/50 cursor-pointer focus:outline-none focus:ring-2 focus:ring-warning-500 transition"
                      title="Add a reviewing office"
                    >
                      <option value="">+ Add Step…</option>
                      {REVIEW_OFFICE_CHOICES.map((o) => (
                        <option key={o} value={o}>
                          {OFFICE_LABEL[o]}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 size-3 text-warning-700" />
                  </div>

                  <ChevronRight className="size-3.5 text-ink-300 shrink-0" aria-hidden="true" />

                  {/* End: Release */}
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 shadow-2xs">
                    <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0" />
                    <span>Signed & Released</span>
                  </div>
                </div>
              </div>

              {/* Higher Approval after Dean */}
              <div className="rounded-xl border border-ink-200/80 bg-white p-3.5 shadow-2xs">
                <div>
                  <p className="text-xs font-bold text-ink-900">
                    Offices after College Dean (Higher University Approvals)
                  </p>
                  <p className="text-xs text-ink-500">
                    Optional offices appended to the route when higher university endorsement is flagged.
                  </p>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {HIGHER_OFFICE_CHOICES.map((off) => {
                    const checked = dtDraft.higherApproval.includes(off)
                    return (
                      <button
                        key={off}
                        type="button"
                        onClick={() => {
                          const next = checked
                            ? dtDraft.higherApproval.filter((x) => x !== off)
                            : [...dtDraft.higherApproval, off]
                          setDtDraft({ ...dtDraft, higherApproval: next })
                        }}
                        className={cn(
                          'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer',
                          checked
                            ? 'border-brand-500 bg-brand-50 text-brand-900 ring-1 ring-brand-500/20 shadow-2xs'
                            : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300 hover:bg-ink-50'
                        )}
                      >
                        <div
                          className={cn(
                            'flex size-4 items-center justify-center rounded transition',
                            checked ? 'bg-brand-600 text-white' : 'border border-ink-300 bg-white'
                          )}
                        >
                          {checked && <Check className="size-3 stroke-[2.5]" />}
                        </div>
                        <span>{OFFICE_LABEL[off]}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* Required Forms & Attachments Checklist */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-ink-700">
                  Required Forms & Attachments Checklist
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={Plus}
                  onClick={() =>
                    setDtDraft({
                      ...dtDraft,
                      requirements: [
                        ...dtDraft.requirements,
                        { id: `req-${Date.now()}`, label: '', required: true, source: '' },
                      ],
                    })
                  }
                >
                  Add Checklist Item
                </Button>
              </div>

              {dtDraft.requirements.map((req, idx) => (
                <div key={req.id || idx} className="rounded-xl border border-ink-200 bg-white p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex-1 min-w-[200px]">
                      <Input
                        type="text"
                        value={req.label}
                        onChange={(e) => {
                          const next = [...dtDraft.requirements]
                          next[idx] = { ...req, label: e.target.value }
                          setDtDraft({ ...dtDraft, requirements: next })
                        }}
                        placeholder="Form or attachment name (e.g. Travel Order form)"
                        className="h-9 text-xs font-semibold"
                      />
                    </div>
                    <Select
                      value={req.required ? 'required' : 'optional'}
                      onChange={(e) => {
                        const next = [...dtDraft.requirements]
                        next[idx] = { ...req, required: e.target.value === 'required' }
                        setDtDraft({ ...dtDraft, requirements: next })
                      }}
                      className="h-9 w-32 text-xs"
                    >
                      <option value="required">Required</option>
                      <option value="optional">Optional</option>
                    </Select>
                    {dtDraft.requirements.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDtDraft({
                            ...dtDraft,
                            requirements: dtDraft.requirements.filter((_, i) => i !== idx),
                          })
                        }
                        className="rounded p-1.5 text-ink-400 hover:bg-danger-50 hover:text-danger-600"
                        aria-label="Remove requirement"
                      >
                        <X className="size-4" />
                      </button>
                    )}
                  </div>
                  <Input
                    type="text"
                    value={req.source ?? ''}
                    onChange={(e) => {
                      const next = [...dtDraft.requirements]
                      next[idx] = { ...req, source: e.target.value }
                      setDtDraft({ ...dtDraft, requirements: next })
                    }}
                    placeholder="Where to get it, e.g., Registrar's Office, HRMO, or Download template above"
                    className="h-8 text-xs"
                  />
                  <Input
                    type="text"
                    value={req.why ?? ''}
                    onChange={(e) => {
                      const next = [...dtDraft.requirements]
                      next[idx] = { ...req, why: e.target.value }
                      setDtDraft({ ...dtDraft, requirements: next })
                    }}
                    placeholder="Purpose / Why it's needed (e.g. Official request approving offices sign)"
                    className="h-8 text-xs text-ink-600"
                  />
                </div>
              ))}
            </div>
          </form>
        )}
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG 2: CONFIRM REMOVE EXTERNAL UNIVERSITY OFFICE                       */}
      {/* ========================================================================= */}
      <Dialog
        open={!!deleteExtTarget}
        onClose={() => setDeleteExtTarget(null)}
        size="md"
        title="Remove External Office"
        description="Are you sure you want to remove this office from the external routing list?"
        busy={deleteExtBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteExtTarget(null)} disabled={deleteExtBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmDeleteExternal}
              loading={deleteExtBusy}
              icon={Trash2}
            >
              Remove Office
            </Button>
          </>
        }
      >
        {deleteExtTarget && (
          <div className="space-y-4">
            <div className="rounded-xl border border-ink-200 bg-ink-50/70 p-3.5 space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink-900 text-sm">{deleteExtTarget.label}</span>
                <Badge tone="neutral">{deleteExtTarget.shortLabel}</Badge>
              </div>
              <p className="text-ink-500">
                Offices listed here appear when the College Secretary dispatches documents to external university units.
              </p>
            </div>
            <p className="text-xs text-ink-600 leading-relaxed">
              Removing <strong className="text-ink-900">{deleteExtTarget.label}</strong> will prevent selecting it for future document dispatches. Existing records and history will remain intact.
            </p>
          </div>
        )}
      </Dialog>

      {/* ========================================================================= */}
      {/* DIALOG 3: CONFIRM PROTOTYPE DEMO RESET                                    */}
      {/* ========================================================================= */}
      <Dialog
        open={isResetDemoModalOpen}
        onClose={() => setIsResetDemoModalOpen(false)}
        size="md"
        title="Reset Prototype Data"
        description="Reset all sample data back to the default institutional initial state?"
        busy={resetDemoBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsResetDemoModalOpen(false)} disabled={resetDemoBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmResetDemo}
              loading={resetDemoBusy}
              icon={RotateCcw}
            >
              Reset Sample Data
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-ink-600 leading-relaxed">
            This will reload all fictional users, documents, notification logs, semester masterlists, and test workflows back to the initial sample seed.
          </p>
          <div className="rounded-lg border border-danger-200 bg-danger-50/60 p-3 text-xs text-danger-800">
            <strong>Warning:</strong> Any new documents, accounts, or custom templates created during this session will be permanently cleared.
          </div>
        </div>
      </Dialog>

    </div>
  )
}
