import { FilePlus2, FolderOpen, SearchX } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useUser } from '../../app/session'
import { DocumentViewToggle, FilterBar, useDocumentFilters, type DocumentViewMode } from '../../components/documents'
import { Button, ButtonLink, Card, EmptyState, PageHeader } from '../../components/ui'
import { controlNumber } from '../../content/language'
import { lastSubmittedAt } from '../../data/engine'
import { typeOf } from '../../data/selectors'
import { useDb } from '../../data/store'
import { formatDate } from '../../lib/time'

export function SubmittedDocumentsPage({ audience }: { audience: 'faculty' | 'student' }) {
  const user = useUser()
  const db = useDb()
  const [viewMode, setViewMode] = useState<DocumentViewMode>('cards')
  const docs = db.documents.filter((doc) => doc.requesterId === user.id)
  const { filters, setFilters, result, active, clear } = useDocumentFilters(db, docs, 'newest')
  const records = result.map((doc) => ({
    id: doc.id,
    title: doc.title,
    type: typeOf(db, doc)?.name ?? '—',
    number: controlNumber(doc),
    submitted: formatDate(lastSubmittedAt(doc)),
  }))

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={audience === 'faculty' ? 'Faculty Workspace' : 'Student Workspace'}
        title="My Documents"
        description="Find and open your submitted document requests."
        actions={<ButtonLink to="/app/requests/new" icon={FilePlus2}>Submit Document Request</ButtonLink>}
      />
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 p-4 sm:px-6">
          <h2 className="text-base font-bold text-ink-950">Submitted requests</h2>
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
