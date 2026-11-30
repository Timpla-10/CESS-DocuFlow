import {
  BookOpen,
  Download,
  Eye,
  FileText,
  Info,
  Search,
  Trash2,
  UploadCloud,
} from 'lucide-react'
import { useState, type ChangeEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Input } from '../../components/form'
import { SyllabusPreviewModal } from '../../components/SyllabusPreviewModal'
import { useToast } from '../../components/Toast'
import { Avatar, Badge, Button, Card, EmptyState, PageHeader, Segmented } from '../../components/ui'
import { downloadGeneratedPdf } from '../../content/language'
import { api, useDb } from '../../data/store'
import type { FacultyEntry, Subject, SyllabusTemplate } from '../../data/types'

const DEFAULT_SYLLABUS_TEMPLATE: SyllabusTemplate = {
  fileName: 'CESS_Official_Course_Syllabus_Template_2026.docx',
  updatedAt: '2026-03-01T08:00:00Z',
  uploadedBy: 'Ms. Carmela Ortiz (College Secretary)',
  fileSize: '142 KB',
}

export function FacultyDirectoryPage() {
  const user = useUser()
  const db = useDb()
  const toast = useToast()
  const [search, setSearch] = useState('')

  const isSecretary = user.role === 'secretary'
  const isFacultyUser = user.role === 'faculty'
  const isDean = user.role === 'dean'
  const isIdsPrincipal = user.role === 'ids_principal'
  const isStudent = user.role === 'student'

  const [secretaryUnit, setSecretaryUnit] = useState<'all' | 'CESS' | 'IDS'>('all')

  const syllabusTemplate: SyllabusTemplate = db.syllabusTemplate || DEFAULT_SYLLABUS_TEMPLATE
  const [isUploadingTemplate, setIsUploadingTemplate] = useState(false)
  const [previewSyllabus, setPreviewSyllabus] = useState<{ faculty: FacultyEntry; subject: Subject } | null>(null)
  const [previewTemplate, setPreviewTemplate] = useState(false)
  const [deleteSyllabusTarget, setDeleteSyllabusTarget] = useState<{ facultyId: string; subjectCode: string } | null>(null)
  const [deleteSyllabusBusy, setDeleteSyllabusBusy] = useState(false)

  // Determine scoped faculty list by role (PM-FEEDBACK-3, 4, 5)
  const scopedFaculty = (() => {
    if (isDean) {
      // College Dean: Limited to CESS Department only (DSEE & DSSH)
      return db.faculty.filter((f) => !f.department.toLowerCase().includes('integrated'))
    }
    if (isIdsPrincipal) {
      // IDS Principal: Limited to IDS Department only
      return db.faculty.filter((f) => f.department.toLowerCase().includes('integrated'))
    }
    if (isStudent) {
      // Student: Limited to professors that teach subjects they are enrolled in this semester
      if (user.department.toLowerCase().includes('english') || user.id === 'u-student-1') {
        return db.faculty.filter((f) =>
          f.subjects.some((s) => s.code.startsWith('EDUC') || s.code.startsWith('ENG')),
        )
      }
      if (user.department.toLowerCase().includes('social') || user.id === 'u-student-2') {
        return db.faculty.filter((f) =>
          f.subjects.some((s) => s.code.startsWith('SOCSCI')),
        )
      }
      if (user.origin === 'IDS' || user.department.toLowerCase().includes('ids')) {
        return db.faculty.filter((f) => f.department.toLowerCase().includes('integrated'))
      }
      return db.faculty.filter((f) =>
        user.origin === 'IDS'
          ? f.department.toLowerCase().includes('integrated')
          : !f.department.toLowerCase().includes('integrated'),
      )
    }
    if (isFacultyUser) {
      // Faculty: Can view and upload their own syllabus but CANNOT view other faculties' syllabi
      return db.faculty.filter(
        (f) =>
          (f.userId && f.userId === user.id) ||
          f.name.trim().toLowerCase() === user.name.trim().toLowerCase(),
      )
    }
    // College Secretary: Full directory with unit filtering
    if (secretaryUnit === 'CESS') {
      return db.faculty.filter((f) => !f.department.toLowerCase().includes('integrated'))
    }
    if (secretaryUnit === 'IDS') {
      return db.faculty.filter((f) => f.department.toLowerCase().includes('integrated'))
    }
    return db.faculty
  })()

  const facultyList = scopedFaculty.filter((f) => {
    if (!search.trim()) return true
    const q = search.toLowerCase()
    return (
      f.name.toLowerCase().includes(q) ||
      f.department.toLowerCase().includes(q) ||
      f.subjects.some((s) => s.code.toLowerCase().includes(q) || s.title.toLowerCase().includes(q))
    )
  })

  // Template Handlers
  const handleDownloadTemplate = () => {
    downloadGeneratedPdf(syllabusTemplate.fileName, 'OFFICIAL CESS COURSE SYLLABUS TEMPLATE', [
      'MINDANAO STATE UNIVERSITY AT NAAWAN',
      'COLLEGE OF EDUCATION AND SOCIAL SCIENCES',
      'OFFICIAL COURSE SYLLABUS & TABLE OF SPECIFICATIONS (TOS) TEMPLATE',
      '',
      `Template File: ${syllabusTemplate.fileName}`,
      `Managed by: ${syllabusTemplate.uploadedBy}`,
      `Last Revision: ${new Date(syllabusTemplate.updatedAt).toLocaleDateString()}`,
      '',
      'INSTRUCTIONS FOR FACULTY MEMBERS:',
      '1. Prepare your syllabus in alignment with the CHED Memorandum Orders and MSU Naawan OBE standards.',
      '2. Ensure Program Educational Objectives (PEOs) and Course Learning Outcomes (CLOs) are explicitly stated.',
      '3. Include a weekly schedule of learning activities, formative assessments, and grading rubric.',
      '4. Upload your completed syllabus file in your faculty portal card under Academic Directory.',
    ])
    toast.info('Template Downloaded', `Downloaded ${syllabusTemplate.fileName}.`)
  }

  const handleTemplateUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setIsUploadingTemplate(true)
    try {
      await api.updateSyllabusTemplate(user, {
        fileName: file.name,
        updatedAt: new Date().toISOString(),
        uploadedBy: `${user.name} (${user.position || 'College Secretary'})`,
        fileSize: `${Math.max(1, Math.round(file.size / 1024))} KB`,
      })
      toast.success(
        'Template Updated',
        `Successfully uploaded ${file.name} as the official syllabus template for all faculty members.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to update syllabus template.'
      toast.error('Upload Failed', msg)
    } finally {
      setIsUploadingTemplate(false)
      e.target.value = ''
    }
  }

  // Faculty Self-Service Syllabus Handlers
  const handleUploadMySyllabus = async (facultyId: string, subjectCode: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await api.uploadFacultySyllabus(user, facultyId, subjectCode, file.name)
      toast.success(
        'Syllabus Uploaded',
        `Uploaded ${file.name} for ${subjectCode}. The College Secretary and students can now view it.`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to upload syllabus.'
      toast.error('Upload Failed', msg)
    } finally {
      e.target.value = ''
    }
  }

  const handleOpenRemoveSyllabus = (facultyId: string, subjectCode: string) => {
    setDeleteSyllabusTarget({ facultyId, subjectCode })
  }

  const handleConfirmRemoveSyllabus = async () => {
    if (!deleteSyllabusTarget) return
    setDeleteSyllabusBusy(true)
    try {
      await api.removeFacultySyllabus(user, deleteSyllabusTarget.facultyId, deleteSyllabusTarget.subjectCode)
      toast.info('Syllabus Removed', `Removed syllabus for ${deleteSyllabusTarget.subjectCode}.`)
      setDeleteSyllabusTarget(null)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to remove syllabus.'
      toast.error('Removal Failed', msg)
    } finally {
      setDeleteSyllabusBusy(false)
    }
  }

  const handleDownloadSyllabus = (fac: FacultyEntry, sub: Subject) => {
    const fileName = sub.syllabusFile || `${sub.code.replace(/\s+/g, '_')}_Syllabus.pdf`
    downloadGeneratedPdf(fileName, `COURSE SYLLABUS: ${sub.code} - ${sub.title}`, [
      `Course Code: ${sub.code}`,
      `Course Title: ${sub.title}`,
      `Instructor: ${fac.name}`,
      `Department: ${fac.department}`,
      `College: College of Education and Social Sciences, MSU at Naawan`,
      '',
      'COURSE OVERVIEW & SYLLABUS SUMMARY:',
      '1. Vision and Mission of Mindanao State University at Naawan',
      '2. Program Outcomes and Course Learning Outcomes (CLOs)',
      '3. Weekly Topic Schedule, Instructional Activities, and Assessment Tasks',
      '4. Grading System, Course Requirements, and Academic References',
    ])
    toast.info('Syllabus Downloaded', `Downloaded ${fileName}.`)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Academic Directory"
        title="Faculty Members, Subjects & Course Syllabi"
        description="Browse College of Education and Social Sciences faculty members, their assigned teaching subjects, and official course syllabi."
      />

      {/* Official Syllabus Template Card */}
      <div className="surface-brand-gradient relative overflow-hidden rounded-2xl p-6 text-white shadow-xl ring-1 ring-white/15">
        <div className="relative flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20 backdrop-blur-md">
              <FileText className="size-6 text-brand-200" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-bold tracking-wide uppercase text-brand-200 ring-1 ring-white/20">
                  Institutional Standard
                </span>
                <span className="text-xs text-white/70">
                  Updated {new Date(syllabusTemplate.updatedAt).toLocaleDateString()}
                </span>
              </div>
              <h2 className="mt-1 text-lg font-bold text-white tracking-tight">Official Course Syllabus Template</h2>
              <p className="mt-0.5 text-xs text-brand-100/80">
                <span className="font-semibold text-white">{syllabusTemplate.fileName}</span>
                {syllabusTemplate.fileSize && (
                  <span className="ml-2 text-brand-200/90">({syllabusTemplate.fileSize})</span>
                )}
                {' • '}
                <span>Uploaded by {syllabusTemplate.uploadedBy}</span>
              </p>
              <p className="mt-2 text-xs text-white/75 max-w-xl">
                Faculties should download this official CESS syllabus template to format course requirements and learning outcomes before submitting.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPreviewTemplate(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3.5 py-2.5 text-xs font-semibold text-white backdrop-blur-sm transition hover:bg-white/20 active:scale-95"
              title="Preview official template on screen"
            >
              <Eye className="size-4 text-brand-200" />
              <span>Preview</span>
            </button>

            {isSecretary && (
              <label
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3.5 py-2.5 text-xs font-semibold text-white backdrop-blur-sm transition hover:bg-white/20 active:scale-95 ${
                  isUploadingTemplate ? 'opacity-60 pointer-events-none' : ''
                }`}
                title="Upload or replace the institutional syllabus template"
              >
                <UploadCloud className="size-4 text-brand-200" />
                <span>{isUploadingTemplate ? 'Uploading…' : 'Replace Template'}</span>
                <input
                  type="file"
                  accept=".docx,.doc,.pdf"
                  className="sr-only"
                  onChange={handleTemplateUpload}
                  disabled={isUploadingTemplate}
                />
              </label>
            )}

            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-bold text-brand-900 shadow-md transition hover:bg-brand-50 active:scale-95"
            >
              <Download className="size-4 text-brand-700" />
              <span>Download Template</span>
            </button>
          </div>
        </div>
      </div>

      {/* Scoping and Role Information Notice (PM-FEEDBACK-3, 4, 5) */}
      {isDean && (
        <div className="flex items-center justify-between rounded-xl border border-brand-200 bg-brand-50/70 p-3.5 text-xs text-brand-900">
          <div className="flex items-center gap-2">
            <Info className="size-4 shrink-0 text-brand-700" />
            <span>
              <strong>Dean Scoped View:</strong> Displaying faculty members and syllabi for College of Education and Social Sciences (CESS) collegiate departments only.
            </span>
          </div>
          <Badge tone="brand">🏛️ CESS Departments</Badge>
        </div>
      )}

      {isIdsPrincipal && (
        <div className="flex items-center justify-between rounded-xl border border-warning-200 bg-warning-50/70 p-3.5 text-xs text-warning-900">
          <div className="flex items-center gap-2">
            <Info className="size-4 shrink-0 text-warning-700" />
            <span>
              <strong>IDS Principal Scoped View:</strong> Displaying faculty members and syllabi for the Integrated Developmental School (IDS) only.
            </span>
          </div>
          <Badge tone="warning">🏫 IDS Department</Badge>
        </div>
      )}

      {isStudent && (
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50/70 p-3.5 text-xs text-brand-900">
          <div className="flex items-center gap-2">
            <Info className="size-4 shrink-0 text-brand-700" />
            <span>
              <strong>Enrolled Course Syllabi:</strong> Displaying assigned professors and course syllabi for your registered subjects this semester.
            </span>
          </div>
          <Badge tone="brand" className="shrink-0 whitespace-nowrap [&>span]:whitespace-nowrap">🎓 1st Semester AY 2026-2027</Badge>
        </div>
      )}

      {isFacultyUser && (
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50/70 p-3.5 text-xs text-brand-900">
          <div className="flex items-center gap-2">
            <Info className="size-4 shrink-0 text-brand-700" />
            <span>
              <strong>Faculty Self-Service Portal:</strong> You can download the official syllabus template and manage syllabi for your assigned subjects. In accordance with university privacy standards, other faculties' syllabi are hidden.
            </span>
          </div>
          <Badge tone="brand" className="shrink-0 whitespace-nowrap [&>span]:whitespace-nowrap">📋 My Teaching Load</Badge>
        </div>
      )}

      {/* Search Input & Secretary Unit Filter */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[260px] flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
            <Input
              type="search"
              placeholder="Search faculty name, department, subject code, or title…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10 pr-4"
            />
          </div>
          {isSecretary && (
            <Segmented<'all' | 'CESS' | 'IDS'>
              label="Unit Selection"
              value={secretaryUnit}
              onChange={setSecretaryUnit}
              options={[
                { value: 'all', label: 'All Units' },
                { value: 'CESS', label: 'CESS Collegiate' },
                { value: 'IDS', label: 'IDS Department' },
              ]}
            />
          )}
        </div>
      </Card>

      {/* Directory Grid */}
      {facultyList.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            icon={BookOpen}
            title={isFacultyUser ? 'No teaching load assigned yet' : 'No faculty or subjects match your search'}
          >
            {isFacultyUser
              ? 'You do not have any subjects or teaching assignments recorded for the current semester. Please coordinate with the College Secretary if your course allocations need to be updated.'
              : 'Try searching with a different instructor name or subject code.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {facultyList.map((fac) => {
            const isMyProfile =
              isFacultyUser &&
              ((fac.userId && fac.userId === user.id) ||
                fac.name.trim().toLowerCase() === user.name.trim().toLowerCase())

            return (
              <Card
                key={fac.id}
                className={`overflow-hidden transition-all ${isMyProfile
                    ? 'ring-2 ring-brand-500 shadow-md'
                    : ''
                  }`}
              >
                <div className="flex items-start justify-between gap-3 border-b border-ink-100 bg-brand-50/40 p-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={fac.name} size="lg" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-ink-900 truncate">{fac.name}</h3>
                        {isMyProfile && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-bold text-brand-800 ring-1 ring-inset ring-brand-300 shrink-0">
                            My Teaching Load
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-ink-500 truncate">{fac.department}</p>
                    </div>
                  </div>
                </div>

                <div className="p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-xs font-bold uppercase tracking-wider text-ink-500">
                      Subjects Handled & Syllabi ({fac.subjects.length})
                    </p>
                    {isMyProfile && (
                      <span className="text-[11px] font-medium text-brand-700">
                        Upload or update your course syllabi below
                      </span>
                    )}
                  </div>

                  {fac.subjects.length === 0 ? (
                    <p className="text-xs text-ink-500">No subjects assigned yet.</p>
                  ) : (
                    <ul className="divide-y divide-ink-100 rounded-xl ring-1 ring-ink-100 overflow-hidden">
                      {fac.subjects.map((sub) => (
                        <li
                          key={`${sub.code}-${sub.title}`}
                          className="flex flex-col gap-2.5 bg-white p-3.5 hover:bg-brand-50/30 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200">
                                {sub.code}
                              </span>
                              <span className="text-xs font-semibold text-ink-900 truncate">{sub.title}</span>
                            </div>
                            {sub.syllabusFile && (
                              <p className="mt-1 flex items-center gap-1.5 truncate text-[11px] text-ink-500">
                                <FileText className="size-3 text-ink-400 shrink-0" />
                                <span className="truncate">{sub.syllabusFile}</span>
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            {/* Preview and Download Buttons (Protected: faculty cannot view other faculty syllabi) */}
                            {sub.syllabusFile ? (
                              !isFacultyUser || isMyProfile ? (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setPreviewSyllabus({ faculty: fac, subject: sub })}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100 active:scale-95 transition"
                                    title={`Preview syllabus for ${sub.code} on screen`}
                                  >
                                    <Eye className="size-3 text-brand-700" />
                                    <span>Preview</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadSyllabus(fac, sub)}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-brand-700 shadow-xs ring-1 ring-ink-200 hover:bg-brand-50 active:scale-95 transition"
                                    title={`Download ${sub.syllabusFile}`}
                                  >
                                    <Download className="size-3" />
                                    <span>Syllabus</span>
                                  </button>
                                </div>
                              ) : (
                                <span className="text-[11px] italic text-ink-400">Restricted to instructor</span>
                              )
                            ) : !isMyProfile ? (
                              <span className="text-[11px] italic text-ink-400">No syllabus uploaded</span>
                            ) : null}

                            {/* Faculty Self-Service Controls (Only on faculty member's own courses) */}
                            {isMyProfile && (
                              <>
                                {sub.syllabusFile ? (
                                  <>
                                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-ink-50 px-2 py-1 text-xs font-medium text-ink-700 shadow-xs ring-1 ring-ink-200 hover:bg-ink-100 transition">
                                      <UploadCloud className="size-3 text-ink-500" />
                                      Replace
                                      <input
                                        type="file"
                                        accept=".pdf,.docx,.doc"
                                        className="sr-only"
                                        onChange={(e) => handleUploadMySyllabus(fac.id, sub.code, e)}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRemoveSyllabus(fac.id, sub.code)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-danger-50 px-2 py-1 text-xs font-medium text-danger-700 ring-1 ring-danger-200 hover:bg-danger-100 transition"
                                      title="Remove this syllabus file"
                                    >
                                      <Trash2 className="size-3" />
                                    </button>
                                  </>
                                ) : (
                                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1 text-xs font-semibold text-white shadow-xs hover:bg-brand-700 transition active:scale-95">
                                    <UploadCloud className="size-3.5" />
                                    Upload Syllabus
                                    <input
                                      type="file"
                                      accept=".pdf,.docx,.doc"
                                      className="sr-only"
                                      onChange={(e) => handleUploadMySyllabus(fac.id, sub.code, e)}
                                    />
                                  </label>
                                )}
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Card>
            )
          })}
        </div>
      )}

      {/* Syllabus In-App Preview Modal */}
      {previewSyllabus && (
        <SyllabusPreviewModal
          open={!!previewSyllabus}
          onClose={() => setPreviewSyllabus(null)}
          faculty={previewSyllabus.faculty}
          subject={previewSyllabus.subject}
        />
      )}

      {/* Official Template In-App Preview Modal */}
      {previewTemplate && (
        <SyllabusPreviewModal
          open={previewTemplate}
          onClose={() => setPreviewTemplate(false)}
          isTemplate
          template={syllabusTemplate}
        />
      )}

      {/* Confirmation Dialog: Remove Syllabus */}
      <Dialog
        open={!!deleteSyllabusTarget}
        onClose={() => setDeleteSyllabusTarget(null)}
        size="md"
        title="Remove Uploaded Syllabus"
        description={
          deleteSyllabusTarget
            ? `Are you sure you want to remove your uploaded syllabus for ${deleteSyllabusTarget.subjectCode}?`
            : undefined
        }
        busy={deleteSyllabusBusy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteSyllabusTarget(null)} disabled={deleteSyllabusBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmRemoveSyllabus}
              loading={deleteSyllabusBusy}
              icon={Trash2}
            >
              Remove Syllabus
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-600 leading-relaxed">
          The uploaded syllabus document will be removed from this course entry. You can upload a new or updated syllabus file at any time.
        </p>
      </Dialog>
    </div>
  )
}
