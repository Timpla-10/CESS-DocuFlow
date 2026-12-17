import { renderAsync } from 'docx-preview'
import { useEffect, useRef, useState } from 'react'
import './DocxViewer.css'

export interface DocxPreparedBy {
  name?: string
  signatureUrl?: string | null
}

interface DocxViewerProps {
  url: string
  className?: string
  onRenderError?: (message: string) => void
  preparedBy?: DocxPreparedBy | null
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i
const PREPARED_LABEL_RE = /^prepared\s+by\s*:?/i
const ALT_SIGNATORY_LABEL_RE = /^(?:submitted|requested)\s+by\s*:?/i
const OTHER_SIGNATORY_RE =
  /^(?:reviewed|approved|noted|endorsed|checked|verified|concurred|recommending\s+approval)\s*(?:by)?\s*:?/i
const ROLE_OR_DATE_RE =
  /^(?:faculty|instructor|professor|teacher|requester|proponent|date(?:\s+signed)?\s*:)/i
const BLANK_PLACEHOLDER_RE = /^[_\-\u2013\u2014.\s]{4,}$/

function buildSignatoryNode(name: string, signatureUrl: string | null, includeName: boolean): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.style.margin = '4px 0'

  if (signatureUrl) {
    const imgWrap = document.createElement('div')
    imgWrap.style.display = 'flex'
    imgWrap.style.alignItems = 'flex-end'
    imgWrap.style.minHeight = '40px'
    imgWrap.style.marginBottom = '-4px'
    const img = document.createElement('img')
    img.src = signatureUrl
    img.alt = `Signature of ${name || 'Faculty'}`
    img.style.maxHeight = '50px'
    img.style.maxWidth = '190px'
    img.style.objectFit = 'contain'
    img.style.mixBlendMode = 'multiply'
    imgWrap.appendChild(img)
    wrap.appendChild(imgWrap)
  }

  if (name && includeName) {
    const nameP = document.createElement('p')
    nameP.textContent = name
    nameP.style.margin = '2px 0'
    nameP.style.fontWeight = '700'
    nameP.style.textTransform = 'uppercase'
    nameP.style.textDecoration = 'underline'
    nameP.style.color = '#111827'
    wrap.appendChild(nameP)
  }

  return wrap
}

function injectIntoParagraphList(
  paragraphs: HTMLParagraphElement[],
  labelRe: RegExp,
  name: string,
  signatureUrl: string | null,
): boolean {
  const labelIdx = paragraphs.findIndex((p) => labelRe.test((p.textContent ?? '').trim()))
  if (labelIdx === -1) return false

  let placeholderP: HTMLParagraphElement | null = null
  let existingNameP: HTMLParagraphElement | null = null
  for (let i = labelIdx + 1; i < paragraphs.length; i += 1) {
    const txt = (paragraphs[i].textContent ?? '').trim()
    if (!txt) continue
    if (OTHER_SIGNATORY_RE.test(txt) || ROLE_OR_DATE_RE.test(txt)) break
    if (BLANK_PLACEHOLDER_RE.test(txt)) {
      placeholderP = paragraphs[i]
      break
    }
    existingNameP = paragraphs[i]
    break
  }

  const wrap = buildSignatoryNode(name, signatureUrl, !existingNameP)
  if (!wrap.childNodes.length) return false
  if (placeholderP) {
    placeholderP.replaceWith(wrap)
  } else if (existingNameP) {
    existingNameP.before(wrap)
  } else {
    paragraphs[labelIdx].after(wrap)
  }
  return true
}

function injectPreparedByDom(root: HTMLElement, preparedBy?: DocxPreparedBy | null) {
  if (!preparedBy) return
  const name = (preparedBy.name ?? '').trim()
  const rawSig = (preparedBy.signatureUrl ?? '').trim().replace(/\s+/g, '')
  const signatureUrl = rawSig && SAFE_DATA_IMAGE_RE.test(rawSig) ? rawSig : null
  if (!name && !signatureUrl) return

  const labelRe = /prepared\s+by/i.test(root.textContent ?? '') ? PREPARED_LABEL_RE : ALT_SIGNATORY_LABEL_RE

  // Priority 1: Table cell containing "Prepared by:" (or "Submitted by:" / "Requested by:")
  const cells = Array.from(root.querySelectorAll('td'))
  const targetCell = cells.find((td) => {
    const paragraphs = Array.from(td.querySelectorAll('p'))
    const firstNonEmpty = paragraphs.find((p) => (p.textContent ?? '').trim().length > 0)
    return Boolean(firstNonEmpty && labelRe.test((firstNonEmpty.textContent ?? '').trim()))
  })
  if (targetCell) {
    const cellParagraphs = Array.from(targetCell.querySelectorAll('p'))
    if (injectIntoParagraphList(cellParagraphs, labelRe, name, signatureUrl)) return
  }

  // Priority 2: Non-table body paragraphs (e.g. faculty request letters, memos, proposals)
  const bodyParagraphs = Array.from(root.querySelectorAll('p')).filter((p) => !p.closest('td'))
  if (injectIntoParagraphList(bodyParagraphs, labelRe, name, signatureUrl)) return

  // Priority 3: Fallback "Prepared by:" box appended at the end of the rendered Word document
  const host = root.querySelector<HTMLElement>('section.syllabus-docx:last-of-type') ?? root
  const fallback = document.createElement('section')
  fallback.style.marginTop = '18px'
  fallback.style.padding = '12px 14px'
  fallback.style.border = '1px solid #334155'
  fallback.style.maxWidth = '320px'
  fallback.style.background = '#ffffff'

  const labelP = document.createElement('p')
  labelP.textContent = 'Prepared by:'
  labelP.style.margin = '0 0 4px'
  labelP.style.fontSize = '12px'
  fallback.appendChild(labelP)

  const sigNode = buildSignatoryNode(name, signatureUrl, true)
  if (!sigNode.childNodes.length) return
  fallback.appendChild(sigNode)

  const roleP = document.createElement('p')
  roleP.textContent = 'Faculty'
  roleP.style.margin = '2px 0 0'
  roleP.style.fontSize = '12px'
  fallback.appendChild(roleP)

  host.appendChild(fallback)
}

export function DocxViewer({ url, className, onRenderError, preparedBy }: DocxViewerProps) {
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
        if (active) {
          injectPreparedByDom(target, preparedBy)
          setState({ url, loading: false })
        }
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
  }, [url, onRenderError, preparedBy])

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
