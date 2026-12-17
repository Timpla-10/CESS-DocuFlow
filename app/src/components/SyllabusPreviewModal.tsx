import { Download } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { FacultyEntry, Subject, SyllabusTemplate } from '../data/types'
import { API_BASE_URL, apiFetch } from '../lib/authApi'
import { downloadStoredFile, openStoredFile } from '../lib/storedFiles'
import { useFacultySignatory } from '../lib/useFacultySignatory'
import { Dialog } from './Dialog'
import { DocxViewer } from './DocxViewer'
import { PreparedByBanner } from './PreparedByBanner'
import { useToast } from './Toast'
import { Button } from './ui'

interface SyllabusPreviewModalProps {
  open: boolean
  onClose: () => void
  faculty?: FacultyEntry
  subject?: Subject
  fileUrl?: string
  previewUrl?: string
  isTemplate?: boolean
  template?: SyllabusTemplate
}

function toHtmlPreviewUrl(source?: string, explicitHtmlUrl?: string): string | undefined {
  if (explicitHtmlUrl) return explicitHtmlUrl
  if (!source) return undefined
  if (source.includes('/preview')) {
    return source.replace(/([?&])raw=true(&|$)/i, (_, p1, p2) => (p1 === '?' && p2 === '&' ? '?' : '')).replace(/\?$/, '')
  }
  const sylDownloadMatch = source.match(/^(.*\/api\/directory\/syllabi\/[^/?#]+)\/download(?:[?#].*)?$/i)
  if (sylDownloadMatch) {
    return `${sylDownloadMatch[1]}/preview`
  }
  return undefined
}

function toSignatoryApiPath(source?: string): string | undefined {
  if (!source) return undefined
  const match = source.match(/\/api\/directory\/syllabi\/([^/?#]+)\/(?:preview|download)/i)
  if (!match) return undefined
  return `/api/directory/syllabi/${match[1]}/signatory`
}

export function SyllabusPreviewModal({ open, onClose, faculty, subject, fileUrl, previewUrl, isTemplate, template }: SyllabusPreviewModalProps) {
  const toast = useToast()
  const downloadSource = isTemplate ? template?.downloadUrl || template?.fileUrl : fileUrl
  const rawSource = isTemplate ? template?.previewUrl || downloadSource : previewUrl || fileUrl
  const name = isTemplate ? template?.fileName : subject?.syllabusFile
  const pdf = /\.pdf$/i.test(name ?? '')
  const image = /\.(png|jpe?g|webp)$/i.test(name ?? '')
  const docx = /\.docx$/i.test(name ?? '')
  const previewable = pdf || image || docx
  const htmlFallbackUrl = docx
    ? toHtmlPreviewUrl(rawSource, isTemplate ? template?.htmlPreviewUrl : undefined)
    : undefined
  const signatoryApiPath = !isTemplate ? toSignatoryApiPath(rawSource || downloadSource) : undefined

  const preparedBy = useFacultySignatory({
    enabled: open && !isTemplate && Boolean(faculty),
    apiPath: signatoryApiPath,
    facultyUserId: faculty?.userId,
    facultyId: faculty?.id,
    facultyName: faculty?.name,
  })
  // Default to Clean Reader (server Mammoth HTML) when available for Word templates/syllabi so complex tables never break,
  // with a one-click toggle to view Original Word Layout via docx-preview.
  const sourceKey = `${open ? 'open' : 'closed'}:${rawSource ?? ''}:${htmlFallbackUrl ?? ''}`
  const [docxModeOverride, setDocxModeOverride] = useState<{ sourceKey: string; mode: 'html' | 'word' } | null>(null)
  const docxMode: 'html' | 'word' =
    docxModeOverride?.sourceKey === sourceKey
      ? docxModeOverride.mode
      : (htmlFallbackUrl ? 'html' : 'word')
  const source = docx && docxMode === 'html' && htmlFallbackUrl ? htmlFallbackUrl : rawSource
  const [preview, setPreview] = useState<{
    source: string
    url?: string
    html?: string
    mimeType?: string
  }>()

  useEffect(() => {
    if (!open || !source || !previewable) return
    let active = true
    let release: (() => void) | undefined
    const isApiSource = source.startsWith('/api/') || Boolean(API_BASE_URL && source.startsWith(`${API_BASE_URL}/api/`))
    const load = async () => {
      if (!isApiSource) {
        const file = await openStoredFile(source)
        if (!active) return file.release()
        release = file.release
        setPreview({ source, url: file.url })
        return
      }
      const apiPath = source.startsWith(`${API_BASE_URL}/api/`) ? source.slice(API_BASE_URL.length) : source
      const response = await apiFetch(apiPath)
      if (!response.ok) throw new Error('The requested file is unavailable or access is denied.')
      const mimeType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
      if (mimeType.includes('text/html') || mimeType.includes('application/xhtml+xml')) {
        setPreview({ source, html: await response.text(), mimeType })
        return
      }
      const url = URL.createObjectURL(await response.blob())
      if (!active) return URL.revokeObjectURL(url)
      release = () => URL.revokeObjectURL(url)
      setPreview({ source, url, mimeType })
    }
    load().catch(() => { if (active) setPreview({ source }) })
    return () => { active = false; release?.() }
  }, [open, source, previewable])

  const handleWordRenderError = useCallback(() => {
    if (htmlFallbackUrl && docxMode !== 'html') {
      setDocxModeOverride({ sourceKey, mode: 'html' })
    }
  }, [htmlFallbackUrl, docxMode, sourceKey])

  const url = preview?.source === source ? preview?.url : undefined
  const html = preview?.source === source ? preview?.html : undefined
  const unavailable = !source || (preview?.source === source && !url && !html)

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isTemplate ? 'Course Syllabus Template' : (subject?.title ?? 'Course Syllabus')}
      description={isTemplate ? name : [subject?.code, faculty?.name, name].filter(Boolean).join(' · ')}
      size="2xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          {docx && htmlFallbackUrl ? (
            <div className="inline-flex rounded-lg bg-ink-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setDocxModeOverride({ sourceKey, mode: 'html' })}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${docxMode === 'html' ? 'bg-white text-brand-800 shadow-2xs' : 'text-ink-600 hover:text-ink-900'}`}
              >
                Clean Reader View
              </button>
              <button
                type="button"
                onClick={() => setDocxModeOverride({ sourceKey, mode: 'word' })}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${docxMode === 'word' ? 'bg-white text-brand-800 shadow-2xs' : 'text-ink-600 hover:text-ink-900'}`}
              >
                Original Word Layout
              </button>
            </div>
          ) : (
            <div />
          )}
          {downloadSource && (
            <Button icon={Download} onClick={() => downloadStoredFile(downloadSource, name).catch(() =>
              toast.error('Download unavailable', 'The original file is unavailable.'),
            )}>
              Download File
            </Button>
          )}
        </div>
      }
    >
      {unavailable ? (
        <p role="status" className="text-sm text-ink-600">The original file is unavailable.</p>
      ) : html ? (
        <iframe
          srcDoc={html}
          title={`${name || 'Word document'} preview`}
          sandbox=""
          className="h-[70vh] sm:h-[76vh] w-full rounded-lg border border-ink-200 bg-white"
        />
      ) : (preview?.mimeType === 'application/pdf' || pdf) && url ? (
        <div className="space-y-3">
          <iframe src={url} title={name} className="h-[64vh] sm:h-[70vh] w-full rounded-lg border border-ink-200" />
          {!isTemplate && <PreparedByBanner preparedBy={preparedBy} />}
        </div>
      ) : (preview?.mimeType?.startsWith('image/') || image) && url ? (
        <div className="space-y-3">
          <img src={url} alt={name} className="mx-auto max-h-[64vh] sm:max-h-[70vh] object-contain" />
          {!isTemplate && <PreparedByBanner preparedBy={preparedBy} />}
        </div>
      ) : docx && url ? (
        <DocxViewer url={url} preparedBy={preparedBy} onRenderError={handleWordRenderError} />
      ) : (
        <p role="status" className="text-sm text-ink-600">
          {previewable ? 'Loading preview…' : 'Preview is unavailable for this file format. Use Download File to view it.'}
        </p>
      )}
    </Dialog>
  )
}
