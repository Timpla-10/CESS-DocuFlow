import { strFromU8, unzipSync } from 'fflate'

export interface DocxRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
}

export interface DocxParagraph {
  kind: 'paragraph'
  style?: string
  align?: 'left' | 'center' | 'right' | 'justify'
  isListItem?: boolean
  runs: DocxRun[]
}

export interface DocxTable {
  kind: 'table'
  rows: DocxParagraph[][][]
}

export type DocxBlock = DocxParagraph | DocxTable

function childElements(node: Element, localName?: string): Element[] {
  const result: Element[] = []
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]
    if (!localName || child.localName === localName) result.push(child)
  }
  return result
}

function firstChild(node: Element, localName: string): Element | undefined {
  for (let i = 0; i < node.children.length; i++) {
    if (node.children[i].localName === localName) return node.children[i]
  }
  return undefined
}

function attrVal(node: Element | undefined): string | undefined {
  if (!node) return undefined
  return node.getAttribute('w:val') ?? node.getAttribute('val') ?? undefined
}

function isFlagEnabled(rPr: Element | undefined, tag: string): boolean {
  if (!rPr) return false
  const el = firstChild(rPr, tag)
  if (!el) return false
  const val = attrVal(el)
  if (tag === 'u') return val !== 'none' && val !== '0' && val !== 'false'
  return val !== '0' && val !== 'false'
}

function parseRunsFromContainer(container: Element): DocxRun[] {
  const runs: DocxRun[] = []
  for (let i = 0; i < container.children.length; i++) {
    const child = container.children[i]
    if (child.localName === 'hyperlink') {
      runs.push(...parseRunsFromContainer(child))
      continue
    }
    if (child.localName !== 'r') continue
    const rPr = firstChild(child, 'rPr')
    const bold = isFlagEnabled(rPr, 'b')
    const italic = isFlagEnabled(rPr, 'i')
    const underline = isFlagEnabled(rPr, 'u')
    let text = ''
    for (let j = 0; j < child.children.length; j++) {
      const part = child.children[j]
      if (part.localName === 't' || part.localName === 'delText') {
        text += part.textContent ?? ''
      } else if (part.localName === 'tab') {
        text += '    '
      } else if (part.localName === 'br' || part.localName === 'cr') {
        text += '\n'
      }
    }
    if (text) runs.push({ text, bold, italic, underline })
  }
  return runs
}

function parseParagraph(p: Element): DocxParagraph {
  const pPr = firstChild(p, 'pPr')
  const style = attrVal(pPr ? firstChild(pPr, 'pStyle') : undefined)
  const jc = attrVal(pPr ? firstChild(pPr, 'jc') : undefined)
  const align =
    jc === 'center' || jc === 'right' || jc === 'both' || jc === 'left'
      ? jc === 'both'
        ? 'justify'
        : jc
      : undefined
  const isListItem = Boolean(pPr && firstChild(pPr, 'numPr'))
  return {
    kind: 'paragraph',
    style,
    align,
    isListItem,
    runs: parseRunsFromContainer(p),
  }
}

function parseTable(tbl: Element): DocxTable {
  const rows: DocxParagraph[][][] = []
  for (const tr of childElements(tbl, 'tr')) {
    const cells: DocxParagraph[][] = []
    for (const tc of childElements(tr, 'tc')) {
      const paragraphs = childElements(tc, 'p').map(parseParagraph)
      cells.push(paragraphs)
    }
    if (cells.length > 0) rows.push(cells)
  }
  return { kind: 'table', rows }
}

/**
 * Parses a `.docx` ArrayBuffer into structured blocks (paragraphs and tables)
 * for safe, dependency-light client-side previewing.
 */
export function parseDocxPreview(buffer: ArrayBuffer): DocxBlock[] {
  const archive = unzipSync(new Uint8Array(buffer))
  const docEntry = archive['word/document.xml']
  if (!docEntry) {
    throw new Error('Could not find document contents inside this .docx file.')
  }
  const xmlText = strFromU8(docEntry)
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml')
  if (doc.querySelector('parsererror')) {
    throw new Error('Could not parse the .docx XML structure.')
  }
  const body = doc.getElementsByTagNameNS('*', 'body')[0] ?? doc.documentElement
  const blocks: DocxBlock[] = []
  for (let i = 0; i < body.children.length; i++) {
    const child = body.children[i]
    if (child.localName === 'p') {
      blocks.push(parseParagraph(child))
    } else if (child.localName === 'tbl') {
      blocks.push(parseTable(child))
    }
  }
  return blocks
}
