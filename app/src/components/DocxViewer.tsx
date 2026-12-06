import { useEffect, useState } from 'react'
import { parseDocxPreview, type DocxBlock, type DocxParagraph } from '../lib/docxPreview'
import { cn } from './ui'

interface DocxViewerProps {
  url: string
  className?: string
}

function alignClass(align?: DocxParagraph['align']) {
  if (align === 'center') return 'text-center'
  if (align === 'right') return 'text-right'
  if (align === 'justify') return 'text-justify'
  return 'text-left'
}

function paragraphStyleClass(style?: string) {
  const normalized = (style ?? '').toLowerCase()
  if (normalized === 'title') return 'text-xl font-bold text-ink-950 mt-2 mb-3'
  if (normalized.includes('heading1') || normalized === 'h1') return 'text-lg font-bold text-ink-950 mt-4 mb-2'
  if (normalized.includes('heading2') || normalized === 'h2') return 'text-base font-bold text-ink-900 mt-3 mb-1.5'
  if (normalized.includes('heading3') || normalized === 'h3') return 'text-sm font-bold text-ink-900 mt-2.5 mb-1'
  return 'text-sm leading-relaxed text-ink-800'
}

function ParagraphView({ p }: { p: DocxParagraph }) {
  const hasContent = p.runs.some((run) => run.text.length > 0)
  if (!hasContent) return <div className="h-3" aria-hidden />
  return (
    <p className={cn('whitespace-pre-wrap break-words', paragraphStyleClass(p.style), alignClass(p.align), p.isListItem && 'pl-5 relative')}>
      {p.isListItem && (
        <span className="absolute left-1.5 text-ink-500" aria-hidden>
          •
        </span>
      )}
      {p.runs.map((run, idx) => (
        <span
          key={idx}
          className={cn(run.bold && 'font-bold', run.italic && 'italic', run.underline && 'underline')}
        >
          {run.text}
        </span>
      ))}
    </p>
  )
}

export function DocxViewer({ url, className }: DocxViewerProps) {
  const [state, setState] = useState<{ url: string; blocks?: DocxBlock[]; error?: string }>({ url })

  useEffect(() => {
    let active = true
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error('Unable to load the document.')
        return res.arrayBuffer()
      })
      .then((buffer) => {
        const blocks = parseDocxPreview(buffer)
        if (active) setState({ url, blocks })
      })
      .catch((err) => {
        if (active) {
          setState({
            url,
            error: err instanceof Error ? err.message : 'Unable to preview this Word document.',
          })
        }
      })
    return () => {
      active = false
    }
  }, [url])

  const loading = state.url !== url || (!state.blocks && !state.error)

  if (loading) {
    return (
      <div className="flex h-[50vh] items-center justify-center rounded-lg border border-ink-200 bg-ink-50/40 p-6">
        <p role="status" className="text-sm text-ink-600">Loading document preview…</p>
      </div>
    )
  }

  if (state.error) {
    return (
      <div className="rounded-lg border border-ink-200 bg-ink-50/40 p-6">
        <p role="status" className="text-sm text-ink-600">{state.error}</p>
      </div>
    )
  }

  const blocks = state.blocks ?? []
  const hasReadableContent = blocks.some((block) =>
    block.kind === 'table'
      ? block.rows.some((row) => row.some((cell) => cell.some((p) => p.runs.length > 0)))
      : block.runs.length > 0,
  )

  if (!hasReadableContent) {
    return (
      <div className="rounded-lg border border-ink-200 bg-ink-50/40 p-6">
        <p role="status" className="text-sm text-ink-600">This document appears to be empty.</p>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'max-h-[65vh] overflow-auto rounded-lg border border-ink-200 bg-ink-100/70 p-3 sm:p-5',
        className,
      )}
    >
      <div className="mx-auto w-full min-w-[760px] max-w-5xl space-y-2 rounded-md border border-ink-200 bg-white px-6 py-7 shadow-sm sm:px-10 sm:py-9">
        {blocks.map((block, index) => {
          if (block.kind === 'paragraph') {
            return <ParagraphView key={index} p={block} />
          }
          return (
            <div key={index} className="my-3 overflow-x-auto">
              <table className="w-full border-collapse border border-ink-300 text-left text-xs sm:text-sm">
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className={rIdx === 0 ? 'bg-ink-50/70' : undefined}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="border border-ink-300 px-2.5 py-1.5 align-top">
                          <div className="space-y-1">
                            {cell.map((p, pIdx) => (
                              <ParagraphView key={pIdx} p={p} />
                            ))}
                          </div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        })}
      </div>
    </div>
  )
}
