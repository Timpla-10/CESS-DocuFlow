import { renderAsync } from 'docx-preview'
import { useEffect, useRef, useState } from 'react'
import { OFFICIAL_OFFICE_LABELS, type OfficialSignatoryItem, type OfficialSignatoryRole } from '../lib/useDocumentSignatories'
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
  officialSignatories?: OfficialSignatoryItem[] | null
  interactiveSignRole?: OfficialSignatoryRole | null
  onClickSignSlot?: (role: OfficialSignatoryRole) => void
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i
const PREPARED_LABEL_RE = /^prepared\s+by\s*:?/i
const ALT_SIGNATORY_LABEL_RE = /^(?:submitted|requested)\s+by\s*:?/i
const OTHER_SIGNATORY_RE =
  /^(?:reviewed|approved|noted|endorsed|checked|verified|concurred|recommending\s+approval)\s*(?:by)?\s*:?/i
const ROLE_OR_DATE_RE =
  /^(?:faculty|instructor|professor|teacher|requester|proponent|date(?:\s+signed)?\s*:)/i
const BLANK_PLACEHOLDER_RE = /^[_\-\u2013\u2014.\s]{4,}$/

// Strictly capped at College Secretary, Department Chairperson, and College Dean ONLY
const EXCLUDED_OFFICIAL_RE =
  /\b(?:chancellor|vice\s+chancellor|ovcaa|ovcaf|vcaf|ovcsas|registrar|ids\s+principal|principal|president|accounting|budget\s+office|hr\s+office|human\s+resource|cashier|student|printed\s+name\s+and\s+signature)\b/i
const SECRETARY_ROLE_RE =
  /\b(?:college\s+secretary|cess\s+secretary|office\s+of\s+the\s+college\s+secretary|col\.?\s*sec\.?)\b/i
const CHAIRPERSON_ROLE_RE =
  /\b(?:department\s+chairperson|dept\.?\s*chairperson|dept\.?\s*chair|department\s+chair|program\s+chair|chairperson)\b/i
const DEAN_ROLE_RE = /\b(?:college\s+dean|cess\s+dean|office\s+of\s+the\s+dean|dean)\b/i
const SECRETARY_HEADING_RE = /^(?:checked|verified|attested|certified|recorded)\s+by\s*:?/i
const CHAIRPERSON_HEADING_RE = /^(?:reviewed|endorsed|recommended)\s+by\s*:?/i
const DEAN_HEADING_RE = /^approved\s+by\s*:?/i
const RECOMMENDING_APPROVAL_RE = /^recommending\s+approval\s*:?/i
const NOTED_BY_RE = /^noted\s+by\s*:?/i
const DATE_SIGNED_RE = /^date(?:\s+signed)?\s*:/i

function isOfficialHeading(txt: string): boolean {
  return (
    SECRETARY_HEADING_RE.test(txt) ||
    CHAIRPERSON_HEADING_RE.test(txt) ||
    DEAN_HEADING_RE.test(txt) ||
    RECOMMENDING_APPROVAL_RE.test(txt) ||
    NOTED_BY_RE.test(txt)
  )
}

function isOfficialRoleOrDate(txt: string): boolean {
  return (
    SECRETARY_ROLE_RE.test(txt) ||
    CHAIRPERSON_ROLE_RE.test(txt) ||
    (DEAN_ROLE_RE.test(txt) && !/\bassociate\s+dean\b/i.test(txt)) ||
    DATE_SIGNED_RE.test(txt)
  )
}

function classifyOfficialRole(lines: string[]): OfficialSignatoryRole | null {
  const cleaned = lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (!cleaned.length) return null
  const first = cleaned[0]
  const joined = cleaned.join(' | ')
  if (PREPARED_LABEL_RE.test(first) || ALT_SIGNATORY_LABEL_RE.test(first)) return null
  if (EXCLUDED_OFFICIAL_RE.test(joined)) return null
  if (SECRETARY_ROLE_RE.test(joined)) return 'secretary'
  if (CHAIRPERSON_ROLE_RE.test(joined)) return 'chairperson'
  if (DEAN_ROLE_RE.test(joined) && !/\bassociate\s+dean\b/i.test(joined)) return 'dean'

  const hasCue =
    cleaned.length <= 6 &&
    (cleaned.some((l) => BLANK_PLACEHOLDER_RE.test(l)) ||
      cleaned.some((l) => DATE_SIGNED_RE.test(l)) ||
      cleaned.length >= 2)
  if (!hasCue) return null
  if (SECRETARY_HEADING_RE.test(first)) return 'secretary'
  if (CHAIRPERSON_HEADING_RE.test(first)) return 'chairperson'
  if (DEAN_HEADING_RE.test(first)) return 'dean'
  if (RECOMMENDING_APPROVAL_RE.test(first)) return 'chairperson'
  if (NOTED_BY_RE.test(first)) return 'secretary'
  return null
}

function formatSignatoryDate(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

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
    // Skip if Backend binary signer already embedded a real <w:drawing> signature image in this cell
    if (targetCell.querySelector('img')) return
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

function buildInteractiveSignButtonNode(
  role: OfficialSignatoryRole,
  onClickSignSlot: (role: OfficialSignatoryRole) => void,
): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.style.margin = '6px 0'
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = `✍ Click to Sign Here (${OFFICIAL_OFFICE_LABELS[role]})`
  btn.style.display = 'inline-flex'
  btn.style.alignItems = 'center'
  btn.style.gap = '6px'
  btn.style.padding = '6px 12px'
  btn.style.borderRadius = '6px'
  btn.style.border = '1.5px dashed #4c2882'
  btn.style.background = '#f5f3ff'
  btn.style.color = '#4c2882'
  btn.style.fontSize = '11.5px'
  btn.style.fontWeight = '700'
  btn.style.cursor = 'pointer'
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClickSignSlot(role)
  })
  wrap.appendChild(btn)
  return wrap
}

function injectOfficialSignatoriesDom(
  root: HTMLElement,
  officialSignatories?: OfficialSignatoryItem[] | null,
  interactiveSignRole?: OfficialSignatoryRole | null,
  onClickSignSlot?: (role: OfficialSignatoryRole) => void,
) {
  const signedByRole = new Map<
    OfficialSignatoryRole,
    { role: OfficialSignatoryRole; officeLabel: string; name: string; signatureUrl: string | null; signedAt?: string | null }
  >()
  if (Array.isArray(officialSignatories)) {
    for (const item of officialSignatories) {
      if (!item || item.status !== 'signed') continue
      if (item.role !== 'secretary' && item.role !== 'chairperson' && item.role !== 'dean') continue
      const name = (item.signerName ?? '').trim()
      const rawSig = (item.signatureUrl ?? '').trim().replace(/\s+/g, '')
      const signatureUrl = rawSig && SAFE_DATA_IMAGE_RE.test(rawSig) ? rawSig : null
      if (!name && !signatureUrl) continue
      signedByRole.set(item.role, {
        role: item.role,
        officeLabel: item.officeLabel,
        name,
        signatureUrl,
        signedAt: item.signedAt,
      })
    }
  }
  const activeInteractiveRole =
    interactiveSignRole &&
    onClickSignSlot &&
    !signedByRole.has(interactiveSignRole)
      ? interactiveSignRole
      : null

  if (signedByRole.size === 0 && !activeInteractiveRole) return

  const injectedRoles = new Set<OfficialSignatoryRole>()

  const applyInteractiveToGroup = (
    paragraphs: HTMLParagraphElement[],
    role: OfficialSignatoryRole,
  ): boolean => {
    if (!onClickSignSlot) return false
    const texts = paragraphs.map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
    const headingIdx = texts.findIndex((t) => isOfficialHeading(t))
    const searchStart = headingIdx !== -1 ? headingIdx + 1 : 0
    let anchorP: HTMLParagraphElement | null = null
    for (let i = searchStart; i < paragraphs.length; i += 1) {
      const txt = texts[i]
      if (!txt) continue
      if (BLANK_PLACEHOLDER_RE.test(txt) || !isOfficialRoleOrDate(txt)) {
        anchorP = paragraphs[i]
        break
      }
    }
    const btnNode = buildInteractiveSignButtonNode(role, onClickSignSlot)
    if (anchorP) {
      anchorP.before(btnNode)
    } else if (headingIdx !== -1) {
      paragraphs[headingIdx].after(btnNode)
    } else if (paragraphs[0]) {
      paragraphs[0].before(btnNode)
    } else {
      return false
    }
    injectedRoles.add(role)
    return true
  }

  const applyToParagraphGroup = (
    paragraphs: HTMLParagraphElement[],
    official: { role: OfficialSignatoryRole; name: string; signatureUrl: string | null; signedAt?: string | null },
  ): boolean => {
    const texts = paragraphs.map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
    const headingIdx = texts.findIndex((t) => isOfficialHeading(t))
    const searchStart = headingIdx !== -1 ? headingIdx + 1 : 0

    let placeholderP: HTMLParagraphElement | null = null
    let existingNameP: HTMLParagraphElement | null = null
    let roleLineP: HTMLParagraphElement | null = null

    for (let i = searchStart; i < paragraphs.length; i += 1) {
      const txt = texts[i]
      if (!txt) continue
      if (isOfficialRoleOrDate(txt)) {
        if (!roleLineP) roleLineP = paragraphs[i]
        continue
      }
      if (BLANK_PLACEHOLDER_RE.test(txt)) {
        placeholderP = paragraphs[i]
        break
      }
      existingNameP = paragraphs[i]
      break
    }

    const wrap = buildSignatoryNode(official.name, official.signatureUrl, !existingNameP)
    if (!wrap.childNodes.length) return false

    if (placeholderP) {
      placeholderP.replaceWith(wrap)
    } else if (existingNameP) {
      existingNameP.before(wrap)
    } else if (headingIdx !== -1) {
      paragraphs[headingIdx].after(wrap)
    } else if (roleLineP) {
      roleLineP.before(wrap)
    } else {
      return false
    }

    const formattedDate = formatSignatoryDate(official.signedAt)
    if (formattedDate) {
      for (const p of paragraphs) {
        const plain = (p.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (DATE_SIGNED_RE.test(plain) && /date(?:\s+signed)?\s*:\s*[_\-\u2013\u2014.\s]*$/i.test(plain)) {
          const prefix = plain.match(/^(date(?:\s+signed)?\s*:)/i)?.[1] ?? 'Date Signed:'
          p.textContent = `${prefix} ${formattedDate}`
          p.style.fontWeight = '600'
        }
      }
    }

    injectedRoles.add(official.role)
    return true
  }

  // Priority 1: Table cells matching College Secretary / Department Chairperson / College Dean
  for (const td of Array.from(root.querySelectorAll('td'))) {
    const paragraphs = Array.from(td.querySelectorAll('p'))
    const role = classifyOfficialRole(paragraphs.map((p) => p.textContent ?? ''))
    if (!role || injectedRoles.has(role)) continue
    if (signedByRole.has(role)) {
      // Skip DOM injection if Backend binary signer already embedded the real image in this cell
      if (td.querySelector('img')) {
        injectedRoles.add(role)
        continue
      }
      applyToParagraphGroup(paragraphs, signedByRole.get(role)!)
    } else if (activeInteractiveRole === role) {
      applyInteractiveToGroup(paragraphs, role)
    }
  }

  // Priority 2: Non-table body paragraphs
  const bodyParagraphs = Array.from(root.querySelectorAll('p')).filter((p) => !p.closest('td'))
  const candidateRoles: OfficialSignatoryRole[] = [
    ...Array.from(signedByRole.keys()),
    ...(activeInteractiveRole ? [activeInteractiveRole] : []),
  ]
  for (const role of candidateRoles) {
    if (injectedRoles.has(role)) continue
    for (let i = 0; i < bodyParagraphs.length; i += 1) {
      const txt = (bodyParagraphs[i].textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!txt || (!isOfficialHeading(txt) && !isOfficialRoleOrDate(txt))) continue
      const group: HTMLParagraphElement[] = [bodyParagraphs[i]]
      if (isOfficialHeading(txt)) {
        for (let j = i + 1; j < Math.min(bodyParagraphs.length, i + 5); j += 1) {
          const nxt = (bodyParagraphs[j].textContent ?? '').replace(/\s+/g, ' ').trim()
          if (!nxt) continue
          if (isOfficialHeading(nxt) || PREPARED_LABEL_RE.test(nxt) || ALT_SIGNATORY_LABEL_RE.test(nxt)) break
          group.push(bodyParagraphs[j])
        }
      } else {
        for (let j = i - 1; j >= Math.max(0, i - 2); j -= 1) {
          const prev = (bodyParagraphs[j].textContent ?? '').replace(/\s+/g, ' ').trim()
          if (!prev) continue
          if (PREPARED_LABEL_RE.test(prev) || ALT_SIGNATORY_LABEL_RE.test(prev)) break
          group.unshift(bodyParagraphs[j])
          if (isOfficialHeading(prev)) break
        }
      }
      if (classifyOfficialRole(group.map((p) => p.textContent ?? '')) === role) {
        if (signedByRole.has(role)) {
          if (applyToParagraphGroup(group, signedByRole.get(role)!)) break
        } else if (activeInteractiveRole === role) {
          if (applyInteractiveToGroup(group, role)) break
        }
      }
    }
  }
}

export function DocxViewer({
  url,
  className,
  onRenderError,
  preparedBy,
  officialSignatories,
  interactiveSignRole,
  onClickSignSlot,
}: DocxViewerProps) {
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
          injectOfficialSignatoriesDom(target, officialSignatories, interactiveSignRole, onClickSignSlot)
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
  }, [url, onRenderError, preparedBy, officialSignatories, interactiveSignRole, onClickSignSlot])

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
