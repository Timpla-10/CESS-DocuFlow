import { Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { FacultyEntry, Subject, SyllabusTemplate } from '../data/types'
import { API_BASE_URL, apiFetch } from '../lib/authApi'
import { downloadStoredFile, openStoredFile } from '../lib/storedFiles'
import { Dialog } from './Dialog'
import { DocxViewer } from './DocxViewer'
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

export function SyllabusPreviewModal({ open, onClose, faculty, subject, fileUrl, previewUrl, isTemplate, template }: SyllabusPreviewModalProps) {
  const toast = useToast()
  const downloadSource = isTemplate ? template?.downloadUrl || template?.fileUrl : fileUrl
  const source = isTemplate ? template?.previewUrl || downloadSource : previewUrl || fileUrl
  const name = isTemplate ? template?.fileName : subject?.syllabusFile
  const pdf = /\.pdf$/i.test(name ?? '')
  const image = /\.(png|jpe?g|webp)$/i.test(name ?? '')
  const docx = /\.docx$/i.test(name ?? '')
  const previewable = pdf || image || docx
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

  const url = preview?.source === source ? preview?.url : undefined
  const unavailable = !source || (preview?.source === source && !url)

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isTemplate ? 'Course Syllabus Template' : (subject?.title ?? 'Course Syllabus')}
      description={isTemplate ? name : [subject?.code, faculty?.name, name].filter(Boolean).join(' · ')}
      size="xl"
      footer={downloadSource && (
        <Button icon={Download} onClick={() => downloadStoredFile(downloadSource, name).catch(() =>
          toast.error('Download unavailable', 'The original file is unavailable.'),
        )}>
          Download File
        </Button>
      )}
    >
      {unavailable ? (
        <p role="status" className="text-sm text-ink-600">The original file is unavailable.</p>
      ) : preview?.source === source && preview.html ? (
        <iframe
          srcDoc={preview.html}
          title={`${name || 'Word document'} preview`}
          sandbox=""
          className="h-[65vh] w-full rounded border border-ink-200 bg-white"
        />
      ) : (preview?.mimeType === 'application/pdf' || pdf) && url ? (
        <iframe src={url} title={name} className="h-[65vh] w-full rounded border border-ink-200" />
      ) : (preview?.mimeType?.startsWith('image/') || image) && url ? (
        <img src={url} alt={name} className="mx-auto max-h-[65vh] object-contain" />
      ) : docx && url ? (
        <DocxViewer url={url} />
      ) : (
        <p role="status" className="text-sm text-ink-600">
          {previewable ? 'Loading preview…' : 'Preview is unavailable for this file format. Use Download File to view it.'}
        </p>
      )}
    </Dialog>
  )
}
