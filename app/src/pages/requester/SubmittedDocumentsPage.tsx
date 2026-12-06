import {
  ArrowLeft,
  ArrowRight,
  Building2,
  ClipboardList,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  MapPin,
  School,
  SearchX,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useUser } from '../../app/session'
import { DocumentViewToggle, FilterBar, useDocumentFilters, type DocumentViewMode } from '../../components/documents'
import { useToast } from '../../components/Toast'
import { Badge, Button, ButtonLink, Card, EmptyState, PageHeader } from '../../components/ui'
import { controlNumber } from '../../content/language'
import { isCustomDocumentType } from '../../data/customDocumentTypes'
import { availableInUnit } from '../../data/documentTypeUnit'
import { lastSubmittedAt } from '../../data/engine'
import { typeOf } from '../../data/selectors'
import { api, useDb } from '../../data/store'
import type { DocumentType, Origin } from '../../data/types'
import { downloadFolderForm } from '../../lib/folderForms'
import { downloadStoredFile } from '../../lib/storedFiles'
import { formatDate } from '../../lib/time'

export function SubmittedDocumentsPage({ audience }: { audience: 'faculty' | 'student' }) {
  const user = useUser()
  const db = useDb()
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const [viewMode, setViewMode] = useState<DocumentViewMode>('cards')

  useEffect(() => {
    void api.refreshDocumentCatalog()
  }, [])

  const derivedOrigin: Origin =
    user.origin ??
    (user.department.includes('Integrated Developmental School') ? 'IDS' : 'CESS')

  // Document folders eligible for this requester's role and academic unit
  const availableFolders = useMemo(
    () =>
      db.documentTypes.filter(
        (type) =>
          !isCustomDocumentType(type.id) &&
          type.audience === audience &&
          availableInUnit(type, derivedOrigin),
      ),
    [db.documentTypes, audience, derivedOrigin],
  )

  const selectedFolderId = searchParams.get('folder')
  const selectedFolder: DocumentType | undefined = availableFolders.find((f) => f.id === selectedFolderId)

  const openFolder = (folderId: string) => {
    setSearchParams({ folder: folderId })
  }

  const closeFolder = () => {
    setSearchParams({})
  }

  const docs = db.documents.filter((doc) => doc.requesterId === user.id)
  const { filters, setFilters, result, active, clear } = useDocumentFilters(db, docs, 'newest')
  const records = result.map((doc) => ({
    id: doc.id,
    title: doc.title,
    type: typeOf(db, doc)?.name ?? '—',
    number: controlNumber(doc),
    submitted: formatDate(lastSubmittedAt(doc)),
  }))

  const handleDownloadTemplate = (folder: DocumentType) => {
    const promise = folder.templateUrl
      ? downloadStoredFile(folder.templateUrl, folder.templateName || `${folder.name}.docx`)
      : downloadFolderForm(folder, folder.unit ?? derivedOrigin)
    promise.catch((err) =>
      toast.error(
        'Template Download Unavailable',
        err instanceof Error ? err.message : 'Unable to download the document template.',
      ),
    )
  }

  const handleDownloadForm = (folder: DocumentType, reqId: string) => {
    const req = folder.requirements.find((r) => r.id === reqId)
    if (!req) return
    const promise = req.formUrl
      ? downloadStoredFile(req.formUrl, req.formName || req.label)
      : downloadFolderForm(folder, folder.unit ?? derivedOrigin, req)
    promise.catch((err) =>
      toast.error(
        'Form Download Unavailable',
        err instanceof Error ? err.message : 'Unable to download the attached form.',
      ),
    )
  }

  // ---------------------------------------------------------------------------
  // FOLDER DETAIL VIEW (When requester opens a specific document folder)
  // ---------------------------------------------------------------------------
  if (selectedFolder) {
    const folderUnit = selectedFolder.unit ?? derivedOrigin
    const folderDocs = docs.filter((doc) => doc.typeId === selectedFolder.id)
    const requiredForms = selectedFolder.requirements.filter((r) => r.required)
    const optionalForms = selectedFolder.requirements.filter((r) => !r.required)

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={closeFolder}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 transition-colors hover:text-brand-900"
          >
            <ArrowLeft className="size-4" aria-hidden />
            <span>Back to My Documents</span>
          </button>
          <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
            <button type="button" onClick={closeFolder} className="hover:underline">
              Document Folders
            </button>
            <span>/</span>
            <span className="font-bold text-ink-900">{selectedFolder.name}</span>
          </div>
        </div>

        {/* Folder Overview & Template Banner */}
        <Card className="overflow-hidden border-brand-200 bg-gradient-to-b from-brand-50/70 to-white">
          <div className="p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3.5">
                <div className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-800 text-white shadow-xs">
                  <Folder className="size-6" aria-hidden />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={folderUnit === 'IDS' ? 'warning' : 'brand'} dot={false}>
                      {folderUnit === 'IDS' ? 'IDS' : 'CESS'}
                    </Badge>
                    <Badge tone="neutral" dot={false}>
                      {selectedFolder.audience === 'faculty' ? 'Faculty Document' : 'Student Document'}
                    </Badge>
                  </div>
                  <h1 className="mt-1.5 text-xl font-extrabold text-brand-950 sm:text-2xl">
                    {selectedFolder.name}
                  </h1>
                  {selectedFolder.summary && (
                    <p className="mt-1 text-sm text-ink-600">{selectedFolder.summary}</p>
                  )}
                </div>
              </div>

              <ButtonLink
                to={`/app/requests/new?type=${encodeURIComponent(selectedFolder.id)}`}
                state={{
                  from: `/app/my-documents?folder=${encodeURIComponent(selectedFolder.id)}`,
                  fromLabel: selectedFolder.name,
                }}
                icon={FilePlus2}
              >
                Submit This Request
              </ButtonLink>
            </div>

            {/* Document Template Download Panel */}
            <div className="mt-5 rounded-xl border border-brand-200/80 bg-white p-4 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200">
                    <FileText className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-brand-700">
                      Official Document Template
                    </p>
                    <p className="mt-0.5 truncate text-sm font-bold text-ink-950">
                      {selectedFolder.templateName || `${selectedFolder.name} Template (.docx)`}
                    </p>
                    <p className="text-xs text-ink-500">
                      Download, accomplish, and include this template when preparing your submission.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={Download}
                  onClick={() => handleDownloadTemplate(selectedFolder)}
                >
                  Download Template
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* Required Forms Preparation Checklist */}
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <ClipboardList className="size-5 text-brand-700" aria-hidden />
                <h2 className="text-base font-bold text-ink-950">Required Forms &amp; Preparation Guide</h2>
                <Badge tone="brand" dot={false}>
                  {requiredForms.length} required
                </Badge>
              </div>
              <p className="mt-1 text-xs text-ink-600">
                Review and prepare all required supporting documents listed below before submitting your request.
              </p>
            </div>
          </div>

          {selectedFolder.requirements.length === 0 ? (
            <p className="mt-4 text-sm text-ink-600">No required supporting forms are listed for this folder.</p>
          ) : (
            <div className="mt-4 space-y-3">
              {[...requiredForms, ...optionalForms].map((req, idx) => (
                <div
                  key={req.id}
                  className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-ink-200 bg-ink-50/30 p-4 transition-colors hover:border-brand-200 hover:bg-brand-50/20"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-brand-800 text-xs font-bold text-white">
                        {idx + 1}
                      </span>
                      <h3 className="text-sm font-bold text-ink-950">{req.label}</h3>
                      <Badge tone={req.required ? 'brand' : 'neutral'} dot={false}>
                        {req.required ? 'Required' : 'Optional'}
                      </Badge>
                    </div>
                    {req.why && <p className="text-xs text-ink-600">{req.why}</p>}
                    {req.source && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-white px-3 py-2 text-xs text-ink-700 ring-1 ring-inset ring-ink-200/80">
                        <MapPin className="mt-0.5 size-3.5 shrink-0 text-brand-700" aria-hidden />
                        <span>
                          <strong className="font-semibold text-ink-900">Where to get this form:</strong> {req.source}
                        </span>
                      </div>
                    )}
                  </div>

                  {req.formUrl && (
                    <div className="shrink-0">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={Download}
                        onClick={() => handleDownloadForm(selectedFolder, req.id)}
                      >
                        {req.formName ? `Download (${req.formName})` : 'Download Form'}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 pt-4">
            <p className="text-xs text-ink-600">
              Ready with your accomplished template and required forms?
            </p>
            <ButtonLink
              to={`/app/requests/new?type=${encodeURIComponent(selectedFolder.id)}`}
              state={{
                from: `/app/my-documents?folder=${encodeURIComponent(selectedFolder.id)}`,
                fromLabel: selectedFolder.name,
              }}
              icon={ArrowRight}
            >
              Proceed to Submit Request
            </ButtonLink>
          </div>
        </Card>

        {/* User's own submissions inside this folder */}
        <Card className="overflow-hidden">
          <div className="border-b border-ink-100 px-5 py-4 sm:px-6">
            <h2 className="text-base font-bold text-ink-950">
              Your Submitted Requests in This Folder ({folderDocs.length})
            </h2>
          </div>
          {folderDocs.length === 0 ? (
            <EmptyState
              icon={FolderOpen}
              title={`No submitted "${selectedFolder.name}" requests yet`}
            >
              Download the template and required forms above, then submit your completed request when ready.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-ink-100">
              {folderDocs.map((doc) => (
                <li key={doc.id} className="px-5 py-3.5 sm:px-6">
                  <Link
                    to={`/app/documents/${doc.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 hover:text-brand-800"
                  >
                    <div>
                      <span className="font-mono text-xs text-brand-700">{controlNumber(doc)}</span>
                      <p className="text-sm font-bold text-ink-950">{doc.title}</p>
                    </div>
                    <span className="text-xs text-ink-500">Submitted {formatDate(lastSubmittedAt(doc))}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // MAIN MY DOCUMENTS VIEW (Document Folders + Submitted Requests)
  // ---------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={audience === 'faculty' ? 'Faculty Workspace' : 'Student Workspace'}
        title="My Documents"
        description={
          audience === 'student'
            ? 'View, filter, and track all of your submitted document requests.'
            : 'Browse available document folders to download templates and checklists, or open your submitted requests.'
        }
        actions={
          <ButtonLink
            to="/app/requests/new"
            state={{ from: '/app/my-documents', fromLabel: 'My Documents' }}
            icon={FilePlus2}
          >
            Submit Document Request
          </ButtonLink>
        }
      />

      {/* Available Document Folders for this User's Role & Unit (hidden for students) */}
      {audience !== 'student' && availableFolders.length > 0 && (
        <Card className="p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-ink-950">Available Document Folders</h2>
                <Badge tone={derivedOrigin === 'IDS' ? 'warning' : 'brand'} dot={false}>
                  {derivedOrigin} · {audience === 'faculty' ? 'Faculty' : 'Student'}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-ink-500">
                Open a folder to view its required forms, obtainment instructions, and downloadable templates before submitting.
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {availableFolders.map((folder) => {
              const folderUnit = folder.unit ?? derivedOrigin
              const reqCount = folder.requirements.filter((r) => r.required).length
              const UnitIcon = folderUnit === 'IDS' ? School : Building2
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => openFolder(folder.id)}
                  className="group flex flex-col justify-between rounded-xl border border-ink-200 bg-white p-4 text-left shadow-2xs transition-all duration-150 hover:border-brand-400 hover:bg-brand-50/30 hover:shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="grid size-9 place-items-center rounded-lg bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 transition-colors group-hover:bg-brand-800 group-hover:text-white">
                        <Folder className="size-4.5" aria-hidden />
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md bg-ink-100 px-2 py-0.5 text-[11px] font-bold text-ink-700">
                        <UnitIcon className="size-3 text-brand-700" aria-hidden />
                        {folderUnit}
                      </span>
                    </div>
                    <h3 className="mt-3 text-sm font-bold text-ink-950 group-hover:text-brand-900">
                      {folder.name}
                    </h3>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-600">
                      <span className="rounded bg-brand-50 px-1.5 py-0.5 font-semibold text-brand-800">
                        {reqCount} Required {reqCount === 1 ? 'Form' : 'Forms'}
                      </span>
                      {folder.templateUrl && (
                        <span className="rounded bg-ink-100 px-1.5 py-0.5 font-medium text-ink-700">
                          Template Available
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-ink-100 pt-2.5 text-xs font-semibold text-brand-700">
                    <span>Open folder &amp; forms</span>
                    <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </div>
                </button>
              )
            })}
          </div>
        </Card>
      )}

      {/* Submitted Requests */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 p-4 sm:px-6">
          <h2 className="text-base font-bold text-ink-950">Submitted Requests</h2>
          <DocumentViewToggle value={viewMode} onChange={setViewMode} />
        </div>
        <FilterBar
          db={db}
          filters={filters}
          setFilters={setFilters}
          audience={audience}
          statuses={[]}
          searchLabel="Search by title, control number, or type…"
        />
        {records.length === 0 ? (
          <EmptyState
            icon={active ? SearchX : FolderOpen}
            title={active ? 'No requests match your filters' : "You haven't submitted any document requests yet"}
            action={active && <Button variant="secondary" size="sm" onClick={clear}>Clear filters</Button>}
          />
        ) : viewMode === 'cards' ? (
          <ul className="grid gap-3 p-4 sm:grid-cols-2 sm:p-6">
            {records.map((record) => (
              <li key={record.id}>
                <Link
                  to={`/app/documents/${record.id}`}
                  className="block h-full rounded-xl border border-ink-200 p-4 hover:border-brand-300 hover:bg-brand-50/50"
                >
                  <span className="break-all font-mono text-xs text-brand-700">{record.number}</span>
                  <h3 className="mt-1 break-words text-sm font-bold text-ink-950">{record.title}</h3>
                  <p className="mt-1 break-words text-xs text-ink-600">{record.type}</p>
                  <p className="mt-3 text-xs text-ink-500">Submitted {record.submitted}</p>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Submitted requests" className="w-full text-left text-sm">
              <thead className="border-b border-ink-100 text-xs text-ink-600">
                <tr>
                  <th scope="col" className="px-4 py-3">Document</th>
                  <th scope="col" className="px-4 py-3">Control number</th>
                  <th scope="col" className="px-4 py-3">Document type</th>
                  <th scope="col" className="px-4 py-3">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {records.map((record) => (
                  <tr key={record.id}>
                    <td className="px-4 py-3">
                      <Link to={`/app/documents/${record.id}`} className="font-semibold text-brand-800 hover:underline">
                        {record.title}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">{record.number}</td>
                    <td className="px-4 py-3">{record.type}</td>
                    <td className="whitespace-nowrap px-4 py-3">{record.submitted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
