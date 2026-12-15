import { renderAsync } from 'docx-preview'
import { useEffect, useRef, useState } from 'react'
import './DocxViewer.css'

interface DocxViewerProps {
  url: string
  className?: string
  onRenderError?: (message: string) => void
}

export function DocxViewer({ url, className, onRenderError }: DocxViewerProps) {
  const container = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ url: string; loading: boolean; error?: string }>({ url, loading: true })

  useEffect(() => {
    const target = container.current
    if (!target) return
    let active = true
    target.replaceChildren()
    setState({ url, loading: true })

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error('Unable to load the document.')
        return res.arrayBuffer()
      })
      .then(async (buffer) => {
        await renderAsync(buffer, target, target, {
          className: 'syllabus-docx',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          useBase64URL: true,
        })
        if (active) setState({ url, loading: false })
      })
      .catch((error: unknown) => {
        target.replaceChildren()
        if (active) {
          const message = error instanceof Error ? error.message : 'Unable to preview this Word document.'
          setState({
            url,
            loading: false,
            error: message,
          })
          onRenderError?.(message)
        }
      })

    return () => {
      active = false
      target.replaceChildren()
    }
  }, [url, onRenderError])

  const loading = state.url !== url || state.loading

  return (
    <div className={`max-h-[68vh] w-full overflow-auto rounded-lg border border-ink-200 bg-ink-100/70 p-2 sm:p-4 ${className ?? ''}`}>
      {loading && (
        <p role="status" className="p-6 text-center text-sm text-ink-600">Loading document preview…</p>
      )}
      {!loading && state.error && (
        <p role="status" className="p-6 text-sm text-ink-600">{state.error}</p>
      )}
      <div ref={container} className="syllabus-docx-preview" aria-label="Word document preview" />
    </div>
  )
}
