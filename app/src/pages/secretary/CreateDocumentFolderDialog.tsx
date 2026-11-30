import { FolderPlus, Plus, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useUser } from '../../app/session'
import { Dialog } from '../../components/Dialog'
import { Field, Input, Textarea } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Button } from '../../components/ui'
import { MAX_FILE_MB } from '../../data/engine'
import { api } from '../../data/store'
import type { DocumentType, Origin } from '../../data/types'
import { saveUploadedFile } from '../../lib/storedFiles'

interface FormDraft { id: string; label: string; file?: File }
const blankForm = (): FormDraft => ({ id: crypto.randomUUID(), label: '' })

export function CreateDocumentFolderDialog({ onClose, onCreated }: {
  onClose: () => void
  onCreated: (type: DocumentType, unit: Origin) => void
}) {
  const user = useUser()
  const toast = useToast()
  const [name, setName] = useState('')
  const [unit, setUnit] = useState<Origin>()
  const [audience, setAudience] = useState<DocumentType['audience']>()
  const [template, setTemplate] = useState<File>()
  const [notes, setNotes] = useState('')
  const [forms, setForms] = useState<FormDraft[]>(() => [blankForm()])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function updateForm(id: string, change: Partial<FormDraft>) {
    setForms((rows) => rows.map((row) => row.id === id ? { ...row, ...change } : row))
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (busy || !unit || !audience) return
    if (!name.trim() || forms.some((form) => !form.label.trim())) {
      setError('Enter a folder name and a name for each required form.')
      return
    }
    if ([template, ...forms.map((form) => form.file)].some((file) =>
      file && (!/\.docx$/i.test(file.name) || file.size === 0 || file.size > MAX_FILE_MB * 1024 * 1024))) {
      setError(`Choose non-empty .docx files up to ${MAX_FILE_MB} MB each.`)
      return
    }
    setBusy(true)
    setError('')
    try {
      const requirements = await Promise.all(forms.map(async ({ id, label, file }) => ({
        id, label: label.trim(), required: true,
        formName: file?.name, formUrl: file && await saveUploadedFile(file),
      })))
      const type = await api.saveDocumentType(user, {
        id: `dt-${crypto.randomUUID()}`, name: name.trim(), unit, audience, requirements,
        summary: notes.trim() || `${unit} ${audience} documents`, processingDays: [3, 5], higherApproval: [],
        cessRoute: unit === 'CESS' ? ['chairperson', 'dean'] : [],
        idsRoute: unit === 'IDS' ? ['ids_principal', 'dean'] : [],
        templateName: template?.name, templateUrl: template && await saveUploadedFile(template),
      })
      toast.success('Folder created', type.name)
      onCreated(type, unit)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create this folder.')
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} busy={busy} title="Create document folder" footer={<>
      <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button form="create-document-folder" type="submit" icon={FolderPlus} loading={busy} disabled={!audience}>Create folder</Button>
    </>}>
      <form id="create-document-folder" onSubmit={create} className="space-y-5">
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <Field label="Folder name" required><Input required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <fieldset><legend className="mb-2 text-sm font-semibold">Document unit</legend>
            <div className="flex gap-2">{(['CESS', 'IDS'] as const).map((value) => (
              <Button key={value} type="button" variant={unit === value ? 'primary' : 'secondary'} aria-pressed={unit === value}
                onClick={() => { if (unit !== value) setAudience(undefined); setUnit(value) }}>{value}</Button>
            ))}</div>
          </fieldset>
          {unit && <fieldset><legend className="mb-2 text-sm font-semibold">Document audience</legend>
            <div className="flex gap-2">{(['student', 'faculty'] as const).map((value) => (
              <Button key={value} type="button" aria-pressed={audience === value} variant={audience === value ? 'primary' : 'secondary'}
                onClick={() => setAudience(value)}>{value === 'student' ? 'Student' : 'Faculty'}</Button>
            ))}</div>
          </fieldset>}
          {audience && <>
            <Field label="Folder template (.docx)" optional hint="Attach an existing Word template or use the blank template generated for this folder.">
              <Input type="file" accept=".docx" onChange={(e) => setTemplate(e.target.files?.[0])} />
            </Field>
            <section className="space-y-3">
              <h3 className="text-sm font-bold">Required forms</h3>
              {forms.map((row, index) => <div key={row.id} className="space-y-3 rounded-xl border border-ink-200 p-3">
                <Field label={`Form ${index + 1} name`} required>
                  <Input required maxLength={160} value={row.label} onChange={(e) => updateForm(row.id, { label: e.target.value })} />
                </Field>
                <Field label={`Form ${index + 1} file (.docx)`} optional hint="A blank Word form is available when no file is attached.">
                  <Input type="file" accept=".docx" onChange={(e) => updateForm(row.id, { file: e.target.files?.[0] })} />
                </Field>
                {forms.length > 1 && <Button type="button" variant="ghost" size="sm" icon={X}
                  onClick={() => setForms(forms.filter((form) => form.id !== row.id))}>Remove form</Button>}
              </div>)}
              <Button type="button" variant="secondary" size="sm" icon={Plus} onClick={() => setForms([...forms, blankForm()])}>Add required form</Button>
            </section>
            <Field label="Submission notes" optional>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </>}
        </fieldset>
        {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
      </form>
    </Dialog>
  )
}
