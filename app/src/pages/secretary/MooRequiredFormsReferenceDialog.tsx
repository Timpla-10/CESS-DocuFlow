import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  FileText,
  ListPlus,
  MapPin,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { Dialog } from '../../components/Dialog'
import { Badge, Button, cn } from '../../components/ui'
import {
  MOO_DOCUMENT_SERVICES,
  type MooDocumentService,
  type MooFormRule,
} from '../../data/mooRequiredFormsCatalog'
import { getMooRequirementCoverage } from '../../lib/requiredFormExpertSystem'

interface DraftSummary {
  name: string
  file?: File
  matchedRuleId?: string
}

export function MooRequiredFormsReferenceDialog({
  open,
  onClose,
  documentTitle,
  audience,
  detectedService,
  pinnedServiceId,
  drafts,
  onSelectService,
  onLoadChecklist,
  onAddSingleForm,
}: {
  open: boolean
  onClose: () => void
  documentTitle: string
  audience?: 'student' | 'faculty'
  detectedService: MooDocumentService | null
  pinnedServiceId: string | null
  drafts: DraftSummary[]
  onSelectService: (serviceId: string) => void
  onLoadChecklist: (service: MooDocumentService) => void
  onAddSingleForm: (service: MooDocumentService, rule: MooFormRule) => void
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'student' | 'faculty'>('all')

  const activeService = useMemo<MooDocumentService>(() => {
    if (pinnedServiceId) {
      const pinned = MOO_DOCUMENT_SERVICES.find((s) => s.id === pinnedServiceId)
      if (pinned) return pinned
    }
    if (detectedService) return detectedService
    if (audience) {
      const firstForAudience = MOO_DOCUMENT_SERVICES.find((s) => s.audience === audience)
      if (firstForAudience) return firstForAudience
    }
    return MOO_DOCUMENT_SERVICES[0]
  }, [pinnedServiceId, detectedService, audience])

  const filteredServices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return MOO_DOCUMENT_SERVICES.filter((service) => {
      if (categoryFilter !== 'all' && service.audience !== categoryFilter) return false
      if (!q) return true
      return (
        service.title.toLowerCase().includes(q) ||
        service.aliases.some((alias) => alias.toLowerCase().includes(q)) ||
        service.requiredForms.some((f) => f.name.toLowerCase().includes(q))
      )
    })
  }, [searchQuery, categoryFilter])

  const coverageList = useMemo(
    () =>
      activeService.requiredForms.map((rule) => ({
        rule,
        status: getMooRequirementCoverage(rule, drafts),
      })),
    [activeService, drafts],
  )

  const attachedCount = coverageList.filter((item) => item.status === 'attached').length
  const listedCount = coverageList.filter((item) => item.status === 'listed').length
  const missingCount = coverageList.filter((item) => item.status === 'missing').length
  const isAutoMatched = detectedService?.id === activeService.id

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="xl"
      title="CESS Manual of Operations (2025) — Required Forms"
      description="Official per-document checklist used by the rule-based scanner to formally name bulk-attached files and fill where to obtain them."
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-600">
            <span className="inline-flex items-center gap-1 font-semibold text-success-700">
              <FileCheck2 className="size-3.5" aria-hidden />
              {attachedCount} attached
            </span>
            {listedCount > 0 && (
              <span className="inline-flex items-center gap-1 font-semibold text-brand-700">
                · {listedCount} listed (awaiting file)
              </span>
            )}
            <span className="text-ink-500">
              · {missingCount} missing of {activeService.requiredForms.length}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button
              variant="primary"
              icon={ListPlus}
              disabled={missingCount === 0}
              onClick={() => {
                onLoadChecklist(activeService)
                onClose()
              }}
            >
              {missingCount === 0
                ? 'Checklist Already Loaded'
                : `Load Checklist (${missingCount} ${missingCount === 1 ? 'form' : 'forms'})`}
            </Button>
          </div>
        </div>
      }
    >
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left column: Browse / Select MOO Document */}
        <div className="flex min-w-0 flex-col rounded-xl border border-ink-200/80 bg-ink-50/50 p-3 lg:col-span-5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink-600">
              <BookOpen className="size-3.5 text-brand-700" aria-hidden />
              <span>MOO Document Types ({filteredServices.length})</span>
            </span>
          </div>

          {/* Search box */}
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter documents or required forms…"
              className="w-full rounded-lg border border-ink-200 bg-white py-1.5 pl-8 pr-3 text-xs text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />
          </div>

          {/* Audience filter pills */}
          <div className="mb-2.5 flex items-center gap-1">
            {(
              [
                { value: 'all', label: 'All (33)' },
                { value: 'student', label: 'Students' },
                { value: 'faculty', label: 'Faculty' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => setCategoryFilter(tab.value)}
                className={cn(
                  'rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                  categoryFilter === tab.value
                    ? 'bg-brand-800 text-white shadow-2xs'
                    : 'bg-white text-ink-600 ring-1 ring-inset ring-ink-200 hover:bg-brand-50 hover:text-brand-800',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Service list */}
          <div className="max-h-[360px] flex-1 space-y-1 overflow-y-auto pr-1">
            {filteredServices.length === 0 ? (
              <p className="py-6 text-center text-xs text-ink-500">
                No CESS MOO documents match &ldquo;{searchQuery}&rdquo;.
              </p>
            ) : (
              filteredServices.map((service) => {
                const selected = service.id === activeService.id
                const isDetected = detectedService?.id === service.id
                return (
                  <button
                    key={service.id}
                    type="button"
                    onClick={() => onSelectService(service.id)}
                    className={cn(
                      'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                      selected
                        ? 'bg-brand-800 text-white shadow-2xs'
                        : 'bg-white text-ink-800 ring-1 ring-inset ring-ink-200/70 hover:bg-brand-50/70 hover:ring-brand-300',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p className={cn('truncate text-xs font-bold', selected ? 'text-white' : 'text-ink-900')}>
                        {service.title}
                      </p>
                      <p className={cn('mt-0.5 text-[11px]', selected ? 'text-brand-200' : 'text-ink-500')}>
                        {service.audience === 'student' ? 'Student' : 'Faculty'} · {service.requiredForms.length}{' '}
                        {service.requiredForms.length === 1 ? 'form' : 'forms'} · p. {service.mooPage}
                      </p>
                    </div>
                    {isDetected && (
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                          selected ? 'bg-white/20 text-white' : 'bg-brand-100 text-brand-800',
                        )}
                      >
                        Match
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>
        </div>

        {/* Right column: Official Required Forms for the Active Document */}
        <div className="flex min-w-0 flex-col rounded-xl border border-ink-200/80 bg-white p-4 lg:col-span-7">
          <div className="mb-3 border-b border-ink-100 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={activeService.audience === 'student' ? 'brand' : 'neutral'} dot={false}>
                {activeService.category}
              </Badge>
              <span className="text-[11px] font-medium text-ink-500">
                CESS MOO 2025 · Page {activeService.mooPage}
              </span>
              {isAutoMatched && (
                <span className="inline-flex items-center gap-1 rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-semibold text-success-700 ring-1 ring-inset ring-success-200">
                  <Sparkles className="size-3" aria-hidden />
                  Auto-matched from Title
                </span>
              )}
            </div>
            <h4 className="mt-1.5 text-base font-bold text-ink-950">{activeService.title}</h4>
            {!detectedService && documentTitle.trim() && (
              <p className="mt-1 text-[11px] text-ink-500">
                &ldquo;{documentTitle.trim()}&rdquo; didn&apos;t match a specific MOO entry automatically — select any document on the left to use its checklist and scanner rules.
              </p>
            )}
          </div>

          <ol className="max-h-[360px] flex-1 space-y-2.5 overflow-y-auto pr-1">
            {coverageList.map(({ rule, status }, idx) => (
              <li
                key={rule.id}
                className={cn(
                  'rounded-xl border p-3 transition-colors',
                  status === 'attached'
                    ? 'border-success-200 bg-success-50/40'
                    : status === 'listed'
                      ? 'border-brand-200 bg-brand-50/40'
                      : 'border-ink-200/80 bg-ink-50/30',
                )}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span
                      className={cn(
                        'mt-0.5 grid size-5 shrink-0 place-items-center rounded-md text-[11px] font-bold',
                        status === 'attached'
                          ? 'bg-success-600 text-white'
                          : status === 'listed'
                            ? 'bg-brand-700 text-white'
                            : 'bg-ink-200 text-ink-700',
                      )}
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-ink-950">{rule.name}</p>
                      <p className="mt-1 flex items-start gap-1 text-[11px] text-ink-600">
                        <MapPin className="mt-0.5 size-3 shrink-0 text-brand-700" aria-hidden />
                        <span>
                          <strong className="font-semibold text-ink-700">Where to secure:</strong> {rule.whereToSecure}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {status === 'attached' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-success-100 px-2 py-0.5 text-[11px] font-semibold text-success-800">
                        <CheckCircle2 className="size-3" aria-hidden />
                        Attached
                      </span>
                    ) : status === 'listed' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-800">
                        <ClipboardCheck className="size-3" aria-hidden />
                        Listed
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onAddSingleForm(activeService, rule)}
                        className="inline-flex items-center gap-1 rounded-lg border border-brand-200 bg-white px-2 py-1 text-[11px] font-semibold text-brand-800 shadow-2xs transition-colors hover:border-brand-400 hover:bg-brand-50"
                      >
                        <Plus className="size-3" aria-hidden />
                        <span>Add</span>
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>

          <div className="mt-3 flex items-center gap-2 rounded-lg bg-brand-50/70 px-3 py-2 text-[11px] text-brand-900 ring-1 ring-inset ring-brand-100">
            <FileText className="size-3.5 shrink-0 text-brand-700" aria-hidden />
            <span>
              Tip: Load the checklist first or drag-and-drop all files directly—the expert system automatically matches files to these formal names and merges them into matching slots.
            </span>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
