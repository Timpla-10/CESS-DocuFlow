import { unzipSync, strFromU8 } from 'fflate'
import { useEffect, useState } from 'react'
import { DocxViewer, type DocxPreparedBy } from './DocxViewer'
import { OfficialSignatoriesStrip } from './OfficialSignatoriesStrip'
import { PreparedByBanner } from './PreparedByBanner'
import { openStoredFile } from '../lib/storedFiles'
import type { OfficialSignatoryItem } from '../lib/useDocumentSignatories'

interface ActualFilePreviewProps {
  url: string
  fileName: string
  className?: string
  preparedBy?: DocxPreparedBy | null
  officialSignatories?: OfficialSignatoryItem[] | null
}

type Grid = string[][]

function parseCsv(text: string): Grid {
  const rows: Grid = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '"' && quoted && text[i + 1] === '"') { cell += '"'; i += 1 }
    else if (char === '"') quoted = !quoted
    else if (char === ',' && !quoted) { row.push(cell); cell = '' }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i += 1
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += char
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

function parseXlsx(bytes: Uint8Array): Grid {
  const files = unzipSync(bytes)
  const workbook = files['xl/workbook.xml']
  const rels = files['xl/_rels/workbook.xml.rels']
  if (!workbook) throw new Error('This Excel workbook could not be read.')
  let sheetPath = 'xl/worksheets/sheet1.xml'
  if (rels) {
    const relDoc = new DOMParser().parseFromString(strFromU8(rels), 'application/xml')
    const firstSheet = new DOMParser().parseFromString(strFromU8(workbook), 'application/xml').querySelector('sheet')
    const rid = firstSheet?.getAttribute('r:id')
    const target = [...relDoc.querySelectorAll('Relationship')].find((item) => item.getAttribute('Id') === rid)?.getAttribute('Target')
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
  }
  const worksheet = files[sheetPath] ?? files['xl/worksheets/sheet1.xml']
  if (!worksheet) throw new Error('This Excel workbook has no readable worksheet.')
  const strings = files['xl/sharedStrings.xml']
    ? [...new DOMParser().parseFromString(strFromU8(files['xl/sharedStrings.xml']), 'application/xml').querySelectorAll('si')]
      .map((item) => [...item.querySelectorAll('t')].map((node) => node.textContent ?? '').join(''))
    : []
  const xml = new DOMParser().parseFromString(strFromU8(worksheet), 'application/xml')
  const grid: Grid = []
  for (const rowNode of xml.querySelectorAll('sheetData row')) {
    const row: string[] = []
    for (const cellNode of rowNode.querySelectorAll(':scope > c')) {
      const ref = cellNode.getAttribute('r') ?? ''
      const colLetters = ref.match(/[A-Z]+/i)?.[0]?.toUpperCase() ?? 'A'
      let col = 0
      for (const letter of colLetters) col = col * 26 + letter.charCodeAt(0) - 64
      col -= 1
      const value = cellNode.querySelector('v')?.textContent ?? cellNode.querySelector('is t')?.textContent ?? ''
      const rendered = cellNode.getAttribute('t') === 's' ? strings[Number(value)] ?? value : value
      row[col] = rendered
    }
    grid.push(row.map((cell) => cell ?? ''))
  }
  return grid
}

export function ActualFilePreview({
  url,
  fileName,
  className,
  preparedBy,
  officialSignatories,
}: ActualFilePreviewProps) {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  const [grid, setGrid] = useState<Grid>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(ext === 'csv' || ext === 'xlsx')

  useEffect(() => {
    if (ext !== 'csv' && ext !== 'xlsx') return
    let active = true
    setLoading(true); setError(''); setGrid(undefined)
    fetch(url).then(async (response) => {
      if (!response.ok) throw new Error('Could not load the original file.')
      return ext === 'csv' ? parseCsv(await response.text()) : parseXlsx(new Uint8Array(await response.arrayBuffer()))
    }).then((rows) => { if (active) setGrid(rows) }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not render this file.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [url, ext])

  const frameClass = className ?? 'h-[65vh] w-full rounded border border-ink-200 bg-white'
  if (ext === 'pdf') {
    return (
      <div className="space-y-3">
        <iframe src={url} title={fileName} className={frameClass} />
        <PreparedByBanner preparedBy={preparedBy} />
        <OfficialSignatoriesStrip signatories={officialSignatories} compact />
      </div>
    )
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
    return (
      <div className="space-y-3">
        <div className="max-h-[65vh] overflow-auto bg-ink-100 p-3 text-center">
          <img src={url} alt={fileName} className="mx-auto max-h-[62vh] object-contain" />
        </div>
        <PreparedByBanner preparedBy={preparedBy} />
        <OfficialSignatoriesStrip signatories={officialSignatories} compact />
      </div>
    )
  }
  if (ext === 'docx') {
    return (
      <DocxViewer
        url={url}
        preparedBy={preparedBy}
        officialSignatories={officialSignatories}
      />
    )
  }
  if (ext === 'csv' || ext === 'xlsx') {
    if (loading) return <p role="status" className="p-6 text-center text-sm text-ink-600">Loading file preview…</p>
    if (error) return <p role="status" className="p-6 text-sm text-ink-600">{error}</p>
    return (
      <div className="space-y-3">
        <div className="max-h-[65vh] overflow-auto rounded border border-ink-200 bg-white">
          <table className="min-w-full border-collapse text-xs">
            <tbody>
              {grid?.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex === 0 ? 'bg-ink-100 font-semibold' : 'odd:bg-white even:bg-ink-50'}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="max-w-xs whitespace-pre-wrap break-words border border-ink-200 px-2 py-1.5">{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!grid?.length && <p className="p-4 text-sm text-ink-600">The workbook contains no visible rows.</p>}
        </div>
        <PreparedByBanner preparedBy={preparedBy} />
        <OfficialSignatoriesStrip signatories={officialSignatories} compact />
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <p role="status" className="p-6 text-sm text-ink-600">An in app preview is unavailable for this file format. Download the original file to view it.</p>
      <PreparedByBanner preparedBy={preparedBy} />
      <OfficialSignatoriesStrip signatories={officialSignatories} compact />
    </div>
  )
}

export function StoredFilePreview({
  source,
  fileName,
  preparedBy,
  officialSignatories,
}: {
  source?: string
  fileName: string
  preparedBy?: DocxPreparedBy | null
  officialSignatories?: OfficialSignatoryItem[] | null
}) {
  const [url, setUrl] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!source) { setError('The original file is unavailable.'); return }
    let active = true
    let release: (() => void) | undefined
    setUrl(undefined); setError('')
    openStoredFile(source).then((file) => {
      if (!active) return file.release()
      release = file.release
      setUrl(file.url)
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load the original file.')
    })
    return () => { active = false; release?.() }
  }, [source])
  if (error) return <p role="status" className="p-6 text-sm text-ink-600">{error}</p>
  if (!url) return <p role="status" className="p-6 text-center text-sm text-ink-600">Loading original file…</p>
  return (
    <ActualFilePreview
      url={url}
      fileName={fileName}
      preparedBy={preparedBy}
      officialSignatories={officialSignatories}
    />
  )
}
