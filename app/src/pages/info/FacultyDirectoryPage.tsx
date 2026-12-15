import { Award, BookOpen, Download, Eye, FileText, Info, Trash2, UploadCloud } from 'lucide-react'
import { useEffect, useState, type ChangeEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Navigate } from 'react-router-dom'
import {
  FilterSearchInput,
  FilterSelectField,
  SearchFilterBar,
} from '../../components/SearchFilterBar'
import { SyllabusPreviewModal } from '../../components/SyllabusPreviewModal'
import { useToast } from '../../components/Toast'
import { Avatar, Badge, Button, Card, EmptyState, PageHeader } from '../../components/ui'
import { downloadStoredFile, uploadDirectorySyllabus } from '../../lib/storedFiles'
import { api, useDb } from '../../data/store'
import type { FacultyEntry, Subject } from '../../data/types'
import { directorySyllabus, facultyDirectoryEntries, teachingAssignment } from '../../data/facultyDirectory'
import {
  canReadFacultyProfile,
  loadDirectoryProfilesForView,
  type Credential,
  type FacultyProfile,
  type FacultyProfileFields,
} from '../../data/facultyProfiles'
import { CredentialPreview } from '../facultyProfiles/CredentialPreview'

export function FacultyDirectoryPage() {
  const user = useUser()
  return user.role === 'faculty'
    ? <Navigate to="/app/faculty-profile" replace />
    : <FacultyDirectory />
}

export function FacultyDirectory({ profiles }: {
  profiles?: Map<string, FacultyProfileFields>
}) {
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

  const syllabusTemplate = db.syllabusTemplate
  const [isUploadingTemplate, setIsUploadingTemplate] = useState(false)
  const [previewSyllabus, setPreviewSyllabus] = useState<{ faculty: FacultyEntry; subject: Subject } | null>(null)
  const [previewTemplate, setPreviewTemplate] = useState(false)
  const [deleteSyllabusTarget, setDeleteSyllabusTarget] = useState<{ facultyId: string; subjectCode: string } | null>(null)
  const [deleteSyllabusBusy, setDeleteSyllabusBusy] = useState(false)
  const [directoryProfiles, setDirectoryProfiles] = useState<Map<string, FacultyProfile>>(new Map())
  const [viewingFaculty, setViewingFaculty] = useState<FacultyEntry | null>(null)
  const [previewCredential, setPreviewCredential] = useState<{ ownerId: string; credential: Credential } | null>(null)

  useEffect(() => {
    void api.refreshSyllabusTemplate()
    void api.refreshFacultyDirectory()
  }, [])

  useEffect(() => {
    let mounted = true
    loadDirectoryProfilesForView(user)
      .then((map) => {
        if (mounted) setDirectoryProfiles(map)
      })
      .catch(() => {
        // Silently ignore if IndexedDB is unavailable; card falls back to directory user fields
      })
    return () => {
      mounted = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by user.id so unrelated store updates never re-trigger fetches
  }, [user.id, profiles])

  // Determine scoped faculty list by role using merged directory entries (users + subjects + syllabi)
  const allDirectoryFaculty = facultyDirectoryEntries(db)
  const scopedFaculty = (() => {
    if (isDean) {
      // College Dean: Limited to CESS Department only (DSEE & DSSH)
      return allDirectoryFaculty.filter((f) => !f.department.toLowerCase().includes('integrated'))
    }
    if (isIdsPrincipal) {
      // IDS Principal: Limited to IDS Department only
      return allDirectoryFaculty.filter((f) => f.department.toLowerCase().includes('integrated'))
    }
    if (isStudent) {
      const isIdsStudent = user.origin === 'IDS' || user.department.toLowerCase().includes('integrated') || user.department.toLowerCase().includes('ids')
      return allDirectoryFaculty.filter((f) =>
        isIdsStudent
          ? f.department.toLowerCase().includes('integrated')
          : !f.department.toLowerCase().includes('integrated'),
      )
    }
    if (isFacultyUser) {
      return allDirectoryFaculty
    }
    // College Secretary: Full directory with unit filtering
    if (secretaryUnit === 'CESS') {
      return allDirectoryFaculty.filter((f) => !f.department.toLowerCase().includes('integrated'))
    }
    if (secretaryUnit === 'IDS') {
      return allDirectoryFaculty.filter((f) => f.department.toLowerCase().includes('integrated'))
    }
    return allDirectoryFaculty
  })()

  const facultyList = scopedFaculty.filter((f) => {
    if (!search.trim()) return true
    const q = search.trim().toLowerCase()
    const profile = f.userId ? profiles?.get(f.userId) : undefined
    return (
      f.name.toLowerCase().includes(q) ||
      profile?.name.toLowerCase().includes(q) ||
      profile?.specialties.toLowerCase().includes(q) ||
      f.department.toLowerCase().includes(q) ||
      f.subjects.some((s) => s.code.toLowerCase().includes(q) || s.title.toLowerCase().includes(q))
    )
  })

  // Template Handlers
  const handleDownloadTemplate = () => {
    downloadStoredFile(syllabusTemplate?.fileUrl, syllabusTemplate?.fileName).catch(() =>
      toast.error('Download unavailable', 'The original syllabus template is unavailable.'),
    )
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
      }, file)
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
      const member = allDirectoryFaculty.find((entry) => entry.id === facultyId || entry.userId === facultyId)
      const subject = member?.subjects.find((entry) => entry.code.toLowerCase() === subjectCode.toLowerCase())
      await uploadDirectorySyllabus(file, {
        subjectCode,
        subjectName: subject?.title,
        academicYear: subject?.academicYear,
        semester: subject?.semester,
      })
      // POST /api/directory/syllabi already persists the file and syllabus record.
      // Invalidate faculty directory and syllabus caches, then force-refresh from server.
      api.invalidateFacultySyllabusCaches()
      await api.refreshFacultyDirectory(true)
      toast.success(
        'Syllabus Uploaded',
        `Uploaded ${file.name} for ${subjectCode}. `,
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
    const record = directorySyllabus(db, fac, sub)
    downloadStoredFile(sub.syllabusDownloadUrl || record?.fileUrl, sub.syllabusFile || record?.fileName).catch(() =>
      toast.error('Download unavailable', 'The original syllabus file is unavailable.'),
    )
  }

  return (
    <div className={isFacultyUser ? 'flex flex-col gap-6' : 'space-y-6'}>
      {!isFacultyUser && <PageHeader
        eyebrow="Academic Directory"
        title="CESS Faculty Directory"
        description="Browse College of Education and Social Sciences faculty members, their assigned teaching subjects, and official course syllabi."
      />}

      {/* Official Syllabus Template Card (Hidden from students) */}
      {!isStudent && (
        <div className="surface-brand-gradient relative order-last overflow-hidden rounded-2xl p-6 text-white shadow-xl ring-1 ring-white/15">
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
                    {syllabusTemplate && <>Updated {new Date(syllabusTemplate.updatedAt).toLocaleDateString()}</>}
                  </span>
                </div>
                <h2 className="mt-1 text-lg font-bold text-white tracking-tight">Official Course Syllabus Template</h2>
                <p className="mt-0.5 text-xs text-brand-100/80">
                  <span className="font-semibold text-white">{syllabusTemplate?.fileName ?? 'No template has been uploaded.'}</span>
                  {syllabusTemplate?.fileSize && (
                    <span className="ml-2 text-brand-200/90">({syllabusTemplate?.fileSize})</span>
                  )}
                  {syllabusTemplate && <span> · Uploaded by {syllabusTemplate?.uploadedBy}</span>}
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
                disabled={!syllabusTemplate?.fileUrl}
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
                disabled={!syllabusTemplate?.fileUrl}
                className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-bold text-brand-900 shadow-md transition hover:bg-brand-50 active:scale-95"
              >
                <Download className="size-4 text-brand-700" />
                <span>Download Template</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
              <strong>Enrolled Faculty Directory:</strong> Browse faculty profiles, areas of expertise, assigned subjects, and course syllabi for your unit.
            </span>
          </div>
          <Badge tone="brand" className="shrink-0 whitespace-nowrap [&>span]:whitespace-nowrap">🎓 1st Semester AY 2026-2027</Badge>
        </div>
      )}

      {/* Standardized Search Input & Secretary Unit Filter */}
      <SearchFilterBar
        variant="card"
        hasActiveFilters={Boolean(search.trim() || (isSecretary && secretaryUnit !== 'all'))}
        onReset={() => {
          setSearch('')
          if (isSecretary) setSecretaryUnit('all')
        }}
      >
        <FilterSearchInput
          label="Search"
          placeholder="Search faculty name, department, subject code, or title…"
          value={search}
          onChange={setSearch}
        />
        {isSecretary && (
          <FilterSelectField
            label="Origin / Unit"
            value={secretaryUnit}
            onChange={(val) => setSecretaryUnit(val as 'all' | 'CESS' | 'IDS')}
          >
            <option value="all">All Units</option>
            <option value="CESS">CESS Collegiate</option>
            <option value="IDS">Faculty Directory</option>
          </FilterSelectField>
        )}
      </SearchFilterBar>

      {/* Directory Grid */}
      {facultyList.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            icon={BookOpen}
            title={
              search.trim() || (isSecretary && secretaryUnit !== 'all')
                ? 'No faculty or subjects match your search'
                : 'No registered faculty members yet'
            }
          >
            {search.trim() || (isSecretary && secretaryUnit !== 'all')
              ? 'Try searching with a different instructor name or subject code.'
              : 'Registered and active faculty accounts will appear here automatically.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {facultyList.map((fac) => {
            const isMyProfile = isFacultyUser && fac.userId === user.id
            const account = db.users.find((member) => member.id === fac.userId)
            const storedProfile = fac.userId ? directoryProfiles.get(fac.userId) : undefined
            const profile = (fac.userId ? profiles?.get(fac.userId) : undefined) ?? storedProfile
            const displayName = profile?.name ?? account?.name ?? fac.name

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
                    <Avatar name={displayName} src={account?.avatarUrl} size="lg" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-ink-900 wrap-anywhere">{displayName}</h3>
                        {isMyProfile && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-bold text-brand-800 ring-1 ring-inset ring-brand-300 shrink-0">
                            Your profile
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-ink-600">{[profile?.title ?? account?.position, fac.department].filter(Boolean).join(' · ')}</p>
                    </div>
                  </div>
                  <Button size="sm" variant="secondary" icon={Eye} onClick={() => setViewingFaculty(fac)}>
                    View profile
                  </Button>
                </div>

                <div className="space-y-2 border-b border-ink-100 p-5 text-sm text-ink-700 empty:hidden">
                  {(profile?.email ?? account?.email) && <p className="wrap-anywhere">{profile?.email ?? account?.email}</p>}
                  {profile?.specialties && <p><strong>Areas of expertise</strong> · {profile.specialties}</p>}
                  {profile?.biography && <p className="whitespace-pre-wrap wrap-anywhere">{profile.biography}</p>}
                  {(['education', 'accomplishments'] as const).map((group) => profile && profile[group].length > 0 && (
                    <section key={group}>
                      <h4 className="font-semibold">{group === 'education' ? 'Educational background' : 'Accomplishments'}</h4>
                      <ul>{profile[group].map((entry) => <li key={entry.id}>{[entry.title, entry.institution, entry.year].filter(Boolean).join(' · ')}</li>)}</ul>
                    </section>
                  ))}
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
                      {fac.subjects.map((sub) => {
                        const assignment = isMyProfile ? teachingAssignment(db, fac, sub) : undefined
                        return (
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
                            {/* Faculty, staff, and students can read syllabi in the directory. Only the owner can change a file. */}
                            {sub.syllabusAvailable === true && sub.syllabusFile ? (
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
                            ) : !isMyProfile ? (
                              <span className="text-[11px] italic text-ink-400">No syllabus uploaded</span>
                            ) : null}

                            {/* Faculty Self-Service Controls (Only on faculty member's own courses) */}
                            {assignment && (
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
                                        onChange={(e) => handleUploadMySyllabus(assignment.id, sub.code, e)}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRemoveSyllabus(assignment.id, sub.code)}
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
                                      onChange={(e) => handleUploadMySyllabus(assignment.id, sub.code, e)}
                                    />
                                  </label>
                                )}
                              </>
                            )}
                          </div>
                        </li>
                        )
                      })}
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
          fileUrl={previewSyllabus.subject.syllabusUrl || directorySyllabus(db, previewSyllabus.faculty, previewSyllabus.subject)?.fileUrl}
          previewUrl={previewSyllabus.subject.syllabusPreviewUrl}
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

      {/* Read-only View Profile Dialog (mirrors Edit Profile fields) */}
      {(() => {
        if (!viewingFaculty) return null
        const owner = viewingFaculty.userId
          ? db.users.find((member) => member.id === viewingFaculty.userId)
          : undefined
        const stored = viewingFaculty.userId ? directoryProfiles.get(viewingFaculty.userId) : undefined
        const fields = (viewingFaculty.userId ? profiles?.get(viewingFaculty.userId) : undefined) ?? stored
        const fullName = fields?.name ?? owner?.name ?? viewingFaculty.name
        const profTitle = fields?.title ?? owner?.position ?? ''
        const contactEmail = fields?.email ?? owner?.email ?? ''
        const specialties = fields?.specialties ?? ''
        const biography = fields?.biography ?? ''
        const education = fields?.education ?? []
        const accomplishments = fields?.accomplishments ?? []
        const credentials = stored?.credentials ?? []
        const canOpenCredential = !!(owner && canReadFacultyProfile(user, owner))

        return (
          <Dialog
            open
            onClose={() => setViewingFaculty(null)}
            size="lg"
            title={fullName}
            description={[profTitle, viewingFaculty.department].filter(Boolean).join(' · ') || 'Faculty Profile'}
            footer={
              <Button variant="secondary" onClick={() => setViewingFaculty(null)}>
                Close
              </Button>
            }
          >
            <div className="space-y-5">
              {/* Personal and professional details */}
              <div className="rounded-xl border border-ink-100 bg-ink-50/60 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={fullName} src={owner?.avatarUrl} size="lg" />
                    <h3 className="text-sm font-bold text-ink-900">Personal and professional details</h3>
                  </div>
                  <Badge tone="neutral" dot={false}>Read-only</Badge>
                </div>
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs font-semibold text-ink-500">Full name</dt>
                    <dd className="mt-0.5 font-medium text-ink-900 wrap-anywhere">{fullName}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-ink-500">Professional title</dt>
                    <dd className="mt-0.5 text-ink-800 wrap-anywhere">{profTitle || 'Not specified'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-ink-500">Profile contact email</dt>
                    <dd className="mt-0.5 text-ink-800 wrap-anywhere">{contactEmail || 'Not provided'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-ink-500">Department</dt>
                    <dd className="mt-0.5 text-ink-800 wrap-anywhere">{viewingFaculty.department || 'Not specified'}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-semibold text-ink-500">Areas of expertise</dt>
                    <dd className="mt-0.5 text-ink-800 wrap-anywhere">{specialties || 'Not specified'}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-semibold text-ink-500">Professional biography</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap text-ink-800 wrap-anywhere">
                      {biography || 'No biography provided yet.'}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Educational background & Accomplishments */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-ink-100 p-4 space-y-2.5">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
                    <BookOpen className="size-4 text-brand-600" aria-hidden />
                    Educational background
                  </h3>
                  {education.length === 0 ? (
                    <p className="text-xs text-ink-500">No education entries added.</p>
                  ) : (
                    <ul className="space-y-2 text-sm">
                      {education.map((entry) => (
                        <li key={entry.id} className="rounded-lg bg-ink-50/70 p-2.5">
                          <p className="font-semibold text-ink-900 wrap-anywhere">{entry.title}</p>
                          {(entry.institution || entry.year) && (
                            <p className="mt-0.5 text-xs text-ink-600 wrap-anywhere">
                              {[entry.institution, entry.year].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-ink-100 p-4 space-y-2.5">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
                    <Award className="size-4 text-brand-600" aria-hidden />
                    Accomplishments
                  </h3>
                  {accomplishments.length === 0 ? (
                    <p className="text-xs text-ink-500">No accomplishments added.</p>
                  ) : (
                    <ul className="space-y-2 text-sm">
                      {accomplishments.map((entry) => (
                        <li key={entry.id} className="rounded-lg bg-ink-50/70 p-2.5">
                          <p className="font-semibold text-ink-900 wrap-anywhere">{entry.title}</p>
                          {(entry.institution || entry.year) && (
                            <p className="mt-0.5 text-xs text-ink-600 wrap-anywhere">
                              {[entry.institution, entry.year].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Credentials */}
              <div className="rounded-xl border border-ink-100 p-4 space-y-2.5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
                  <FileText className="size-4 text-brand-600" aria-hidden />
                  Credentials
                </h3>
                {credentials.length === 0 ? (
                  <p className="text-xs text-ink-500">No credentials added.</p>
                ) : (
                  <ul className="divide-y divide-ink-100">
                    {credentials.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink-900 wrap-anywhere">{item.title}</p>
                          <p className="text-xs text-ink-500 wrap-anywhere">{item.category} · {item.fileName}</p>
                        </div>
                        {canOpenCredential && viewingFaculty.userId && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setPreviewCredential({ ownerId: viewingFaculty.userId!, credential: item })}
                          >
                            View
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Subjects Handled & Course Syllabi (viewable by others) */}
              <div className="rounded-xl border border-ink-100 p-4 space-y-2.5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
                  <BookOpen className="size-4 text-brand-600" aria-hidden />
                  Subjects Handled &amp; Course Syllabi
                </h3>
                {(() => {
                  const profileSubjects = fields?.subjects ?? []
                  const list =
                    profileSubjects.length > 0
                      ? profileSubjects.map((s) => {
                          const dirSubj = viewingFaculty.subjects.find(
                            (entry) => entry.code.trim().toLowerCase() === s.code.trim().toLowerCase(),
                          )
                          return {
                            code: s.code,
                            title: s.title,
                            term: [s.semester, s.academicYear].filter(Boolean).join(' · '),
                            syllabusFile: s.syllabusFile || dirSubj?.syllabusFile,
                            syllabusUrl: dirSubj?.syllabusUrl,
                            syllabusDownloadUrl: dirSubj?.syllabusDownloadUrl,
                            syllabusPreviewUrl: dirSubj?.syllabusPreviewUrl,
                          }
                        })
                      : viewingFaculty.subjects.map((s) => ({
                          code: s.code,
                          title: s.title,
                          term: [s.semester, s.academicYear].filter(Boolean).join(' · '),
                          syllabusFile: s.syllabusFile,
                          syllabusUrl: s.syllabusUrl,
                          syllabusDownloadUrl: s.syllabusDownloadUrl,
                          syllabusPreviewUrl: s.syllabusPreviewUrl,
                        }))
                  if (list.length === 0) {
                    return <p className="text-xs text-ink-500">No subjects assigned yet.</p>
                  }
                  return (
                    <ul className="divide-y divide-ink-100">
                      {list.map((subj) => (
                        <li key={`${subj.code}-${subj.title}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-700 ring-1 ring-inset ring-brand-200">
                                {subj.code}
                              </span>
                              <span className="text-sm font-semibold text-ink-900 wrap-anywhere">{subj.title}</span>
                            </div>
                            {subj.term && <p className="mt-0.5 text-xs text-ink-500">{subj.term}</p>}
                            {subj.syllabusFile && (
                              <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-600 wrap-anywhere">
                                <FileText className="size-3.5 shrink-0 text-ink-400" aria-hidden />
                                <span>{subj.syllabusFile}</span>
                              </p>
                            )}
                          </div>
                          {subj.syllabusFile && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={Eye}
                              onClick={() =>
                                setPreviewSyllabus({
                                  faculty: viewingFaculty,
                                  subject: {
                                    code: subj.code,
                                    title: subj.title,
                                    syllabusFile: subj.syllabusFile,
                                    syllabusUrl: subj.syllabusUrl,
                                    syllabusDownloadUrl: subj.syllabusDownloadUrl,
                                    syllabusPreviewUrl: subj.syllabusPreviewUrl,
                                  },
                                })
                              }
                            >
                              Preview Syllabus
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )
                })()}
              </div>
            </div>
          </Dialog>
        )
      })()}

      {previewCredential && (
        <CredentialPreview
          key={previewCredential.credential.id}
          user={user}
          ownerId={previewCredential.ownerId}
          credential={previewCredential.credential}
          onClose={() => setPreviewCredential(null)}
        />
      )}
    </div>
  )
}
