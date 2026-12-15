import { openStoredFile } from './storedFiles'

export interface PdfSignatureBlockInput {
  actionLabel: string
  printedName?: string
  roleLabel: string
  dateSigned: string
  imageSrc?: string
}

export interface PreparedPdfSignatureBlock {
  actionLabel: string
  printedName?: string
  roleLabel: string
  dateSigned: string
  jpegBytes?: Uint8Array
  pixelWidth?: number
  pixelHeight?: number
}

const encoder = new TextEncoder()

function estimateTimesTextWidth(text: string, fontSize: number, bold = false): number {
  let units = 0
  for (const ch of text) {
    if (ch === ' ') {
      units += 250
    } else if ('.,:;\'|!ilIjtf()[]'.includes(ch)) {
      units += bold ? 330 : 300
    } else if ('r-"/'.includes(ch)) {
      units += bold ? 400 : 360
    } else if ('mwMW'.includes(ch)) {
      units += bold ? 920 : 860
    } else if (ch >= 'A' && ch <= 'Z') {
      units += bold ? 720 : 680
    } else if (ch >= '0' && ch <= '9') {
      units += 500
    } else {
      units += bold ? 520 : 480
    }
  }
  return (units / 1000) * fontSize
}

function escapePdfText(s: string): string {
  return s
    .replace(/[^\x20-\x7E]/g, '-')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

async function rasterizeSignatureToJpeg(
  imageSrc: string,
): Promise<{ jpegBytes: Uint8Array; pixelWidth: number; pixelHeight: number } | null> {
  if (typeof document === 'undefined' || !imageSrc) return null
  let urlToLoad = imageSrc
  let release: (() => void) | undefined
  try {
    if (!imageSrc.startsWith('data:') && !imageSrc.startsWith('blob:')) {
      const opened = await openStoredFile(imageSrc)
      urlToLoad = opened.url
      release = opened.release
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = urlToLoad
    await img.decode()
    const w = Math.max(1, img.naturalWidth || 300)
    const h = Math.max(1, img.naturalHeight || 100)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // Flatten transparent PNGs onto crisp white paper background for PDF JPEG stream
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92)
    const comma = dataUrl.indexOf(',')
    if (comma === -1) return null
    return {
      jpegBytes: base64ToBytes(dataUrl.slice(comma + 1)),
      pixelWidth: w,
      pixelHeight: h,
    }
  } catch {
    return null
  } finally {
    release?.()
  }
}

/**
 * Builds a valid binary PDF 1.4 document with embedded traditional institutional
 * signature blocks (unboxed centered signature image over bold printed name above
 * horizontal line, centered role label below, and `Date Signed:` with underlined date —
 * no "ELECTRONIC SIGNATURES" heading or card).
 */
export function buildSignedSummaryPdfBytes(
  heading: string,
  lines: string[],
  blocks: PreparedPdfSignatureBlock[],
): Uint8Array {
  const PAGE_W = 612
  const PAGE_H = 792
  const MARGIN_X = 54
  const LINE_STEP = 15
  const SIG_BLOCK_H = 128
  const SIG_COL_X = [MARGIN_X, 326]
  const SIG_LINE_W = 200
  const SIG_IMG_MAX_W = 176
  const SIG_IMG_MAX_H = 44

  interface PageBucket {
    ops: string[]
    images: Array<{ name: string; objId: number }>
  }

  const pages: PageBucket[] = [{ ops: [], images: [] }]
  let currentPage = pages[0]
  let y = 740

  // Header & body text lines
  currentPage.ops.push(
    'BT',
    '/F1 14 Tf',
    `${MARGIN_X} ${y} Td`,
    '(MINDANAO STATE UNIVERSITY AT NAAWAN) Tj',
    '0 -18 Td',
    '/F1 11 Tf',
    '(College of Education and Social Sciences - CESS DocuFlow) Tj',
    '0 -28 Td',
    '/F1 13 Tf',
    `(${escapePdfText(heading)}) Tj`,
    '0 -22 Td',
    '/F1 10 Tf',
  )
  y -= 18 + 28 + 22

  for (const line of lines) {
    if (y < 72) {
      currentPage.ops.push('ET')
      currentPage = { ops: [], images: [] }
      pages.push(currentPage)
      y = 740
      currentPage.ops.push('BT', '/F1 10 Tf', `${MARGIN_X} ${y} Td`)
    }
    currentPage.ops.push(`(${escapePdfText(line)}) Tj`, `0 -${LINE_STEP} Td`)
    y -= LINE_STEP
  }
  currentPage.ops.push('ET')

  // Prepare image XObjects starting after Catalog(1), Pages(2), Font F1(3), Font F2(4)
  // Page objects and Content objects are allocated after image objects so IDs stay deterministic.
  const imageObjects: Array<{ objId: number; width: number; height: number; bytes: Uint8Array }> = []
  let nextObjId = 5
  const blockImageRef = new Map<number, { name: string; objId: number; width: number; height: number }>()

  blocks.forEach((block, idx) => {
    if (block.jpegBytes && block.pixelWidth && block.pixelHeight) {
      const objId = nextObjId++
      const name = `Im${idx + 1}`
      imageObjects.push({
        objId,
        width: block.pixelWidth,
        height: block.pixelHeight,
        bytes: block.jpegBytes,
      })
      blockImageRef.set(idx, { name, objId, width: block.pixelWidth, height: block.pixelHeight })
    }
  })

  // Render traditional signature blocks in a clean 2-column institutional layout
  if (blocks.length > 0) {
    y -= 24
    for (let rowStart = 0; rowStart < blocks.length; rowStart += 2) {
      if (y - SIG_BLOCK_H < 56) {
        currentPage = { ops: [], images: [] }
        pages.push(currentPage)
        y = 720
      }

      const rowBlocks = blocks.slice(rowStart, rowStart + 2)
      rowBlocks.forEach((block, colIdx) => {
        const blockIdx = rowStart + colIdx
        const x = SIG_COL_X[colIdx]
        const printedName = block.printedName?.trim().toUpperCase() || ''
        const actionY = y
        const lineY = actionY - (printedName ? 72 : 56)
        const printedNameY = lineY + 5
        const roleY = lineY - 14
        const dateY = roleY - 22

        // Action label (e.g. Prepared by: / Verified by: / Endorsed by: / Approved by:)
        currentPage.ops.push(
          'BT',
          '/F1 10 Tf',
          `1 0 0 1 ${x} ${actionY} Tm`,
          `(${escapePdfText(block.actionLabel)}) Tj`,
          'ET',
        )

        // Actual signature image centered directly over the printed name & signature line
        const imgRef = blockImageRef.get(blockIdx)
        if (imgRef) {
          const scale = Math.min(SIG_IMG_MAX_W / imgRef.width, SIG_IMG_MAX_H / imgRef.height)
          const drawW = Number((imgRef.width * scale).toFixed(2))
          const drawH = Number((imgRef.height * scale).toFixed(2))
          const drawX = Number((x + (SIG_LINE_W - drawW) / 2).toFixed(2))
          const drawY = Number((printedName ? lineY + 18 : lineY + 3).toFixed(2))
          currentPage.ops.push(`q ${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm /${imgRef.name} Do Q`)
          currentPage.images.push({ name: imgRef.name, objId: imgRef.objId })
        }

        // Printed name in bold uppercase centered directly above horizontal signature line
        if (printedName) {
          let nameFontSize = 10
          let nameWidth = estimateTimesTextWidth(printedName, nameFontSize, true)
          if (nameWidth > SIG_LINE_W - 4) {
            nameFontSize = Math.max(8, Number(((SIG_LINE_W - 4) / nameWidth * nameFontSize).toFixed(2)))
            nameWidth = estimateTimesTextWidth(printedName, nameFontSize, true)
          }
          const nameX = Number((x + Math.max(0, (SIG_LINE_W - nameWidth) / 2)).toFixed(2))
          currentPage.ops.push(
            'BT',
            `/F2 ${nameFontSize} Tf`,
            `1 0 0 1 ${nameX} ${printedNameY} Tm`,
            `(${escapePdfText(printedName)}) Tj`,
            'ET',
          )
        }

        // Solid horizontal signature line (no card border or container)
        currentPage.ops.push(`0.75 w 0 0 0 RG ${x} ${lineY} m ${x + SIG_LINE_W} ${lineY} l S`)

        // Role / Office title centered beneath the line
        const roleWidth = estimateTimesTextWidth(block.roleLabel, 10, false)
        const roleX = Number((x + Math.max(0, (SIG_LINE_W - roleWidth) / 2)).toFixed(2))
        currentPage.ops.push(
          'BT',
          '/F1 10 Tf',
          `1 0 0 1 ${roleX} ${roleY} Tm`,
          `(${escapePdfText(block.roleLabel)}) Tj`,
          'ET',
        )

        // Date Signed: with recorded date resting above horizontal underline
        const dateLineStart = x + 64
        const dateLineEnd = x + SIG_LINE_W
        currentPage.ops.push(
          'BT',
          '/F1 10 Tf',
          `1 0 0 1 ${x} ${dateY} Tm`,
          '(Date Signed:) Tj',
          `1 0 0 1 ${dateLineStart + 4} ${dateY} Tm`,
          `(${escapePdfText(block.dateSigned)}) Tj`,
          'ET',
          `0.65 w 0 0 0 RG ${dateLineStart} ${dateY - 2} m ${dateLineEnd} ${dateY - 2} l S`,
        )
      })

      y -= SIG_BLOCK_H + 14
    }
  }

  // Allocate Page + Content object IDs
  const pageObjIds: number[] = []
  const pagePairs: Array<{ pageId: number; contentId: number; bucket: PageBucket }> = []
  for (const bucket of pages) {
    const pageId = nextObjId++
    const contentId = nextObjId++
    pageObjIds.push(pageId)
    pagePairs.push({ pageId, contentId, bucket })
  }

  // Assemble binary PDF chunks with exact byte offsets
  const chunks: Uint8Array[] = []
  let byteOffset = 0
  const appendBytes = (bytes: Uint8Array) => {
    chunks.push(bytes)
    byteOffset += bytes.length
  }
  const appendStr = (str: string) => appendBytes(encoder.encode(str))

  const offsets = new Map<number, number>()
  const totalObjects = nextObjId - 1

  appendStr('%PDF-1.4\n')
  appendBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))

  // 1: Catalog
  offsets.set(1, byteOffset)
  appendStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')

  // 2: Pages
  offsets.set(2, byteOffset)
  appendStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`)

  // 3: Font F1 (Times-Roman matches institutional serif document sheet)
  offsets.set(3, byteOffset)
  appendStr('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>\nendobj\n')

  // 4: Font F2 (Times-Bold for printed signatory names)
  offsets.set(4, byteOffset)
  appendStr('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>\nendobj\n')

  // Image XObjects
  for (const img of imageObjects) {
    offsets.set(img.objId, byteOffset)
    appendStr(
      `${img.objId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`,
    )
    appendBytes(img.bytes)
    appendStr('\nendstream\nendobj\n')
  }

  // Page & Content objects
  for (const { pageId, contentId, bucket } of pagePairs) {
    const xObjectDict =
      bucket.images.length > 0
        ? ` /XObject << ${bucket.images.map((i) => `/${i.name} ${i.objId} 0 R`).join(' ')} >>`
        : ''
    offsets.set(pageId, byteOffset)
    appendStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xObjectDict} >> >>\nendobj\n`,
    )

    const streamBytes = encoder.encode(bucket.ops.join('\n'))
    offsets.set(contentId, byteOffset)
    appendStr(`${contentId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`)
    appendBytes(streamBytes)
    appendStr('\nendstream\nendobj\n')
  }

  const xrefOffset = byteOffset
  appendStr(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`)
  for (let id = 1; id <= totalObjects; id += 1) {
    const off = offsets.get(id) ?? 0
    appendStr(`${String(off).padStart(10, '0')} 00000 n \n`)
  }
  appendStr(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`)

  const result = new Uint8Array(byteOffset)
  let pos = 0
  for (const c of chunks) {
    result.set(c, pos)
    pos += c.length
  }
  return result
}

export async function downloadSignedSummaryPdf(
  fileName: string,
  heading: string,
  lines: string[],
  signatures: PdfSignatureBlockInput[],
): Promise<void> {
  const prepared: PreparedPdfSignatureBlock[] = await Promise.all(
    signatures.map(async (sig) => {
      const raster = sig.imageSrc ? await rasterizeSignatureToJpeg(sig.imageSrc) : null
      return {
        actionLabel: sig.actionLabel,
        printedName: sig.printedName,
        roleLabel: sig.roleLabel,
        dateSigned: sig.dateSigned,
        ...(raster ?? {}),
      }
    }),
  )

  const bytes = buildSignedSummaryPdfBytes(heading, lines, prepared)
  const pdfCopy = new Uint8Array(bytes.byteLength)
  pdfCopy.set(bytes)
  const blob = new Blob([pdfCopy.buffer], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}
