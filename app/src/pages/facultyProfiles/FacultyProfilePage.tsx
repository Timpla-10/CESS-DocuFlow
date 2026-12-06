import { Award, BookOpen, FileText, Plus, Save, UserRound, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { UploadUserSignatureButton } from '../../components/DocumentSignatures'
import { Field, Input, Select, Textarea } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Avatar, Badge, Button, Card } from '../../components/ui'
import { FriendlyError } from '../../content/language'
import {
  CREDENTIAL_CATEGORIES, CREDENTIAL_FILE_LIMIT_MB, PROFILE_ENTRY_LIMIT, credentialFileError,
  facultyProfileErrors, loadFacultyDirectoryFields, loadFacultyProfile, newProfile, saveFacultyProfile,
  type Credential, type CredentialCategory, type FacultyProfile, type FacultyProfileFields, type PendingCredential, type ProfileEntry, type ProfileSubject,
} from '../../data/facultyProfiles'
import { api } from '../../data/store'
import type { User } from '../../data/types'
import { uploadDirectorySyllabus } from '../../lib/storedFiles'
import { CredentialPreview } from './CredentialPreview'
import { FacultyDirectory } from '../info/FacultyDirectoryPage'

export function FacultyProfilePage() {
  const user = useUser()
  return <FacultyProfileWorkspace key={user.id} user={user} />
}

function FacultyProfileWorkspace({ user }: { user: User }) {
  const [searchParams] = useSearchParams()
  const [directory, setDirectory] = useState(new Map<string, FacultyProfileFields>())
  const [profile, setProfile] = useState<FacultyProfile | null>(null)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let mounted = true
    loadFacultyDirectoryFields(user).then(
      (fields) => { if (mounted) setDirectory(fields) },
      (error) => { if (mounted) setFailure(error instanceof FriendlyError ? error.message : 'Could not load faculty profiles.') },
    )
    return () => { mounted = false }
  }, [user, retry])

  const toast = useToast()
  const shouldEditProfile = searchParams.get('edit') === 'profile'
  useEffect(() => {
    if (!shouldEditProfile) return
    let mounted = true
    loadFacultyProfile(user).then(
      (loaded) => { if (mounted) setProfile(loaded ?? newProfile(user)) },
      () => { if (mounted) toast.error('Could not open your profile', 'Please try again.') },
    )
    return () => { mounted = false }
  }, [shouldEditProfile, user, toast])

  return (
    <div className="space-y-5">
      <header className="flex items-start gap-4 rounded-2xl border border-brand-200/70 bg-brand-50 p-4 sm:items-center sm:p-6">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-600 text-white"><UserRound className="size-5" aria-hidden /></span>
        <div className="min-w-0">
          <h1 className="text-xl font-extrabold text-brand-900 sm:text-2xl">CESS Faculty Profile</h1>
        </div>
      </header>
      {failure && <Card className="space-y-3 p-4"><p role="alert" className="text-sm text-danger-800">{failure}</p><Button variant="secondary" onClick={() => { setFailure(''); setRetry((value) => value + 1) }}>Try again</Button></Card>}
      {profile ? (
        <ProfileEditor initial={profile} user={user} onCancel={() => setProfile(null)} onSaved={(saved) => {
          setDirectory((previous) => new Map(previous).set(user.id, saved))
          setProfile(null)
        }} />
      ) : <FacultyDirectory profiles={directory} />}
    </div>
  )
}

function ProfileEditor({ initial, user, onCancel, onSaved }: {
  initial: FacultyProfile; user: User; onCancel: () => void; onSaved: (profile: FacultyProfile) => void
}) {
  const toast = useToast()
  const [draft, setDraft] = useState(initial)
  const [uploads, setUploads] = useState<PendingCredential[]>([])
  const [showUpload, setShowUpload] = useState(false)
  const [preview, setPreview] = useState<Credential | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [saveError, setSaveError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const errors = attempted ? facultyProfileErrors(draft) : {}
  const credentialCount = draft.credentials.length + uploads.length

  function setField<K extends keyof FacultyProfile>(field: K, value: FacultyProfile[K]) {
    setDraft((previous) => ({ ...previous, [field]: value }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setAttempted(true)
    setSaveError('')
    if (Object.keys(facultyProfileErrors(draft)).length > 0) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    setBusy(true)
    try {
      const updated = await saveFacultyProfile(user, { ...draft, keep: draft.credentials.map((item) => item.id), uploads })
      api.syncOwnFacultySubjects(user, updated.subjects ?? [])
      toast.success('Faculty profile saved')
      onSaved(updated)
    } catch (error) {
      setSaveError(error instanceof FriendlyError ? error.message : 'Could not save your profile. Try again.')
    } finally { setBusy(false) }
  }

  return (
    <>
      <form ref={form} onSubmit={save} noValidate className="space-y-5">
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <Card className="space-y-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Avatar name={draft.name || user.name} src={user.avatarUrl} size="lg" />
                <h2 className="text-base font-bold">Personal and professional details</h2>
              </div>
              <UploadUserSignatureButton user={user} compact />
            </div>
            {user.signatureImage && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-ink-100 bg-ink-50/70 px-3 py-2">
                <span className="text-xs font-semibold text-ink-600">Saved E-Signature:</span>
                <img src={user.signatureImage} alt={`Electronic signature of ${user.name}`} className="h-10 max-w-full rounded bg-white px-2 py-1 object-contain" />
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name" required error={errors.name}><Input required value={draft.name} maxLength={100} onChange={(e) => setField('name', e.target.value)} /></Field>
              <Field label="Professional title" required error={errors.title}><Input required value={draft.title} maxLength={120} onChange={(e) => setField('title', e.target.value)} /></Field>
              <Field label="Profile contact email" optional error={errors.email}><Input type="email" value={draft.email} maxLength={160} onChange={(e) => setField('email', e.target.value)} /></Field>
              <Field label="Areas of expertise" optional error={errors.specialties}><Input value={draft.specialties} maxLength={240} onChange={(e) => setField('specialties', e.target.value)} /></Field>
              <Field label="Professional biography" optional error={errors.biography} className="sm:col-span-2"><Textarea value={draft.biography} maxLength={1500} onChange={(e) => setField('biography', e.target.value)} /></Field>
            </div>
            <p className="text-sm text-ink-600"><strong>Department</strong> {user.department}</p>
          </Card>

          <div className="grid items-start gap-5 xl:grid-cols-2">
            <EntryEditor group="education" entries={draft.education} errors={errors} onChange={(entries) => setField('education', entries)} />
            <EntryEditor group="accomplishments" entries={draft.accomplishments} errors={errors} onChange={(entries) => setField('accomplishments', entries)} />
          </div>

          <SubjectsHandledEditor
            subjects={draft.subjects ?? []}
            errors={errors}
            onChange={(subjects) => setField('subjects', subjects)}
          />

          <Card className="space-y-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 text-base font-bold"><FileText className="size-4 text-brand-600" aria-hidden />Credentials</h2>
              <Button icon={Plus} variant="secondary" size="sm" disabled={credentialCount >= PROFILE_ENTRY_LIMIT} onClick={() => setShowUpload(true)}>Add credential</Button>
            </div>
            <p className="text-sm text-ink-600">Credential additions and removals take effect when you save the profile.</p>
            {!credentialCount && <p className="rounded-lg bg-ink-50 p-3 text-sm text-ink-600">No credentials added.</p>}
            {credentialCount > 0 && <ul className="divide-y divide-ink-100">
              {draft.credentials.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0"><p className="wrap-anywhere text-sm font-semibold">{item.title}</p><p className="wrap-anywhere text-xs text-ink-600">{item.category} · {item.fileName}</p></div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" aria-label={`View ${item.title}`} onClick={() => setPreview(item)}>View</Button>
                  <Button size="sm" variant="ghost" aria-label={`Remove ${item.title}`} onClick={() => setField('credentials', draft.credentials.filter((entry) => entry.id !== item.id))}>Remove</Button>
                </div>
              </li>)}
              {uploads.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0"><p className="wrap-anywhere text-sm font-semibold">{item.title}</p><p className="wrap-anywhere text-xs text-ink-600">{item.category} · {item.file.name}</p></div>
                <div className="flex flex-wrap items-center gap-2"><Badge tone="warning">Pending save</Badge><Button size="sm" variant="ghost" aria-label={`Remove ${item.title}`} onClick={() => setUploads((items) => items.filter((entry) => entry.id !== item.id))}>Remove</Button></div>
              </li>)}
            </ul>}
          </Card>
        </fieldset>
        {saveError && <p role="alert" className="rounded-lg bg-danger-50 p-3 text-sm text-danger-800">{saveError}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-200 bg-white p-4">
          <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="submit" icon={Save} loading={busy} loadingText="Saving profile…" className="w-full sm:w-auto">Save faculty profile</Button>
        </div>
      </form>
      {showUpload && <CredentialUpload onClose={() => setShowUpload(false)} onAdd={(item) => { setUploads((items) => [...items, item]); setShowUpload(false) }} />}
      {preview && <CredentialPreview key={preview.id} user={user} ownerId={user.id} credential={preview} onClose={() => setPreview(null)} />}
    </>
  )
}

function EntryEditor({ group, entries, errors, onChange }: { group: 'education' | 'accomplishments'; entries: ProfileEntry[]; errors: Record<string, string>; onChange: (entries: ProfileEntry[]) => void }) {
  const education = group === 'education'
  const Icon = education ? BookOpen : Award
  const singular = education ? 'education entry' : 'accomplishment'
  const panel = useRef<HTMLDivElement>(null)

  function add() {
    const id = crypto.randomUUID()
    onChange([...entries, { id, title: '', institution: '', year: '' }])
    requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>(`[name="entry-${id}"]`)?.focus())
  }

  function change(id: string, field: 'title' | 'institution' | 'year', value: string) {
    onChange(entries.map((entry) => entry.id === id ? { ...entry, [field]: value } : entry))
  }

  return (
    <Card className="p-4 sm:p-6">
      <div ref={panel} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-base font-bold"><Icon className="size-4 text-brand-600" aria-hidden />{education ? 'Educational background' : 'Accomplishments'}</h2>
          <Button icon={Plus} data-add-entry variant="secondary" size="sm" disabled={entries.length >= PROFILE_ENTRY_LIMIT} onClick={add}>Add {singular}</Button>
        </div>
        {!entries.length && <p className="rounded-lg bg-ink-50 p-3 text-sm text-ink-600">{education ? 'Add degrees and other academic qualifications.' : 'Add awards, publications, and other professional accomplishments.'}</p>}
        {errors[group] && <p role="alert" className="text-sm text-danger-800">{errors[group]}</p>}
        {entries.map((entry, index) => (
          <fieldset key={entry.id} className="min-w-0 rounded-xl border border-ink-200 px-3 pb-3 sm:px-4">
            <legend className="px-1 text-sm font-semibold text-ink-700">{entry.title.trim() || `${education ? 'Education entry' : 'Accomplishment'} ${index + 1}`}</legend>
            <div className="grid gap-3">
              <Field label={education ? 'Degree or qualification' : 'Accomplishment title'} required error={errors[`${group}-${entry.id}-title`]}><Input name={`entry-${entry.id}`} maxLength={140} required value={entry.title} onChange={(e) => change(entry.id, 'title', e.target.value)} /></Field>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
                <Field label={education ? 'Institution' : 'Organization'} optional error={errors[`${group}-${entry.id}-institution`]}><Input maxLength={140} value={entry.institution} onChange={(e) => change(entry.id, 'institution', e.target.value)} /></Field>
                <Field label="Year" optional error={errors[`${group}-${entry.id}-year`]}><Input inputMode="numeric" maxLength={4} value={entry.year} onChange={(e) => change(entry.id, 'year', e.target.value)} /></Field>
              </div>
              <Button variant="ghost" size="sm" icon={X} className="justify-self-start" aria-label={`Remove ${entry.title.trim() || `${singular} ${index + 1}`}`} onClick={() => {
                onChange(entries.filter((item) => item.id !== entry.id))
                requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('[data-add-entry]')?.focus())
              }}>Remove entry</Button>
            </div>
          </fieldset>
        ))}
      </div>
    </Card>
  )
}

function CredentialUpload({ onClose, onAdd }: { onClose: () => void; onAdd: (item: PendingCredential) => void }) {
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<CredentialCategory>('Certificate')
  const [file, setFile] = useState<File | null>(null)
  const [attempted, setAttempted] = useState(false)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttempted(true)
    if (!title.trim() || !file || credentialFileError(file)) {
      const form = event.currentTarget
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    onAdd({ id: crypto.randomUUID(), title: title.trim(), category, file })
  }
  return (
    <Dialog open onClose={onClose} title="Add credential" description={`Choose a PDF, PNG, or JPEG up to ${CREDENTIAL_FILE_LIMIT_MB} MB.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="add-credential" icon={Plus}>Add to profile</Button></>}>
      <form id="add-credential" onSubmit={submit} noValidate className="space-y-4">
        <Field label="Credential title" required error={attempted && !title.trim() ? 'Enter a credential title.' : undefined}><Input required maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Credential category" required><Select required value={category} onChange={(e) => setCategory(e.target.value as CredentialCategory)}>{CREDENTIAL_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</Select></Field>
        <Field label="Credential file" required error={file || attempted ? credentialFileError(file) : undefined}><Input type="file" required accept=".pdf,.png,.jpg,.jpeg" className="h-auto py-2" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      </form>
    </Dialog>
  )
}

function SubjectsHandledEditor({
  subjects,
  errors,
  onChange,
}: {
  subjects: ProfileSubject[]
  errors: Record<string, string>
  onChange: (subjects: ProfileSubject[]) => void
}) {
  const toast = useToast()
  const addSubject = () => {
    onChange([
      ...subjects,
      { id: crypto.randomUUID(), code: '', title: '', semester: '1st Semester', academicYear: '2026-2027', syllabusFile: '' },
    ])
  }

  const updateSubject = (id: string, patch: Partial<ProfileSubject>) => {
    onChange(subjects.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  }

  return (
    <Card className="p-4 sm:p-6">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <BookOpen className="size-4 text-brand-600" aria-hidden />
              Subjects Handled &amp; Course Syllabi
            </h2>
            <p className="mt-0.5 text-xs text-ink-600">
              List the courses you handle and attach your course syllabus so students and colleagues can view them in your profile.
            </p>
          </div>
          <Button icon={Plus} variant="secondary" size="sm" onClick={addSubject}>
            Add subject
          </Button>
        </div>

        {subjects.length === 0 ? (
          <p className="rounded-lg bg-ink-50 p-3 text-sm text-ink-600">
            No subjects added yet. Click &ldquo;Add subject&rdquo; to list the courses you handle.
          </p>
        ) : (
          <div className="space-y-3">
            {subjects.map((subj, idx) => (
              <fieldset key={subj.id} className="min-w-0 rounded-xl border border-ink-200 px-3 pb-3 pt-2 sm:px-4">
                <legend className="px-1 text-sm font-semibold text-ink-700">
                  {subj.code.trim() || `Subject ${idx + 1}`}
                </legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Course code" required error={errors[`subject-${subj.id}-code`]}>
                    <Input
                      required
                      maxLength={30}
                      placeholder="e.g. EDUC 101"
                      value={subj.code}
                      onChange={(e) => updateSubject(subj.id, { code: e.target.value })}
                    />
                  </Field>
                  <Field label="Course title" required error={errors[`subject-${subj.id}-title`]}>
                    <Input
                      required
                      maxLength={160}
                      placeholder="e.g. The Child and Adolescent Learners"
                      value={subj.title}
                      onChange={(e) => updateSubject(subj.id, { title: e.target.value })}
                    />
                  </Field>
                  <Field label="Semester" optional>
                    <Input
                      maxLength={40}
                      placeholder="e.g. 1st Semester"
                      value={subj.semester ?? ''}
                      onChange={(e) => updateSubject(subj.id, { semester: e.target.value })}
                    />
                  </Field>
                  <Field label="Academic year" optional>
                    <Input
                      maxLength={20}
                      placeholder="e.g. 2026-2027"
                      value={subj.academicYear ?? ''}
                      onChange={(e) => updateSubject(subj.id, { academicYear: e.target.value })}
                    />
                  </Field>
                  <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ink-50 p-2.5">
                    <div className="min-w-0 text-xs">
                      <span className="font-semibold text-ink-700">Course syllabus: </span>
                      <span className="text-ink-600 wrap-anywhere">
                        {subj.syllabusFile || 'No syllabus uploaded'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-brand-800 hover:bg-brand-50">
                        <span>{subj.syllabusFile ? 'Replace syllabus' : 'Upload syllabus'}</span>
                        <input
                          type="file"
                          accept=".pdf,.doc,.docx"
                          className="sr-only"
                          onChange={async (e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ''
                            if (!file) return
                            try {
                              const uploaded = await uploadDirectorySyllabus(file, {
                                subjectCode: subj.code,
                                subjectName: subj.title,
                                academicYear: subj.academicYear,
                                semester: subj.semester,
                              })
                              api.invalidateFacultySyllabusCaches()
                              updateSubject(subj.id, { syllabusFile: uploaded.fileName, syllabusUrl: uploaded.fileUrl })
                            } catch (error) {
                              toast.error('Syllabus Upload Failed', error instanceof Error ? error.message : 'Could not upload the syllabus.')
                            }
                          }}
                        />
                      </label>
                      {subj.syllabusFile && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => updateSubject(subj.id, { syllabusFile: '', syllabusUrl: '' })}
                        >
                          Clear
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        icon={X}
                        onClick={() => onChange(subjects.filter((s) => s.id !== subj.id))}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </div>
    </Card>
  )
}
