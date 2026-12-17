import { Check, Move, X } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { SignaturePlacement } from '../data/types'
import { openStoredFile } from '../lib/storedFiles'
import { formatDate } from '../lib/time'
import { OFFICIAL_OFFICE_LABELS, type OfficialSignatoryItem, type OfficialSignatoryRole } from '../lib/useDocumentSignatories'

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i

function PlacedSigImage({ src, alt }: { src: string; alt: string }) {
  const cleaned = src.trim().replace(/\s+/g, '')
  const isSafeData = SAFE_DATA_IMAGE_RE.test(cleaned)
  const isBlob = src.startsWith('blob:')
  const [resolved, setResolved] = useState<{ source: string; url: string }>()

  useEffect(() => {
    if (isSafeData || isBlob || !src) return
    let active = true
    let release: (() => void) | undefined
    openStoredFile(src)
      .then((file) => {
        if (active) {
          release = file.release
          setResolved({ source: src, url: file.url })
        } else {
          file.release()
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
      release?.()
    }
  }, [isSafeData, isBlob, src])

  const effectiveSrc = isSafeData ? cleaned : isBlob ? src : resolved?.source === src ? resolved.url : ''
  if (!effectiveSrc) return null

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      draggable={false}
      className="mx-auto max-h-14 w-full object-contain object-bottom mix-blend-multiply select-none pointer-events-none"
    />
  )
}

interface InDocumentSignOverlayProps {
  children: ReactNode
  attachmentId: string
  officialSignatories: OfficialSignatoryItem[]
  /** Active placement mode when an official is clicking inside the document to place their e-sign */
  placingMode: {
    role: OfficialSignatoryRole
    signerName: string
    signatureImage: string
    busy?: boolean
  } | null
  onConfirmPlacement: (placement: SignaturePlacement) => void
  onCancelPlacement: () => void
}

export function InDocumentSignOverlay({
  children,
  attachmentId,
  officialSignatories,
  placingMode,
  onConfirmPlacement,
  onCancelPlacement,
}: InDocumentSignOverlayProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [draftPos, setDraftPos] = useState<{ xPct: number; yPct: number; widthPct: number } | null>(null)
  const draggingRef = useRef(false)

  const placedSignatories = officialSignatories.filter((item) => {
    if (item.status !== 'signed' || !item.placement) return false
    if (item.placement.attachmentId && item.placement.attachmentId !== attachmentId) return false
    return true
  })

  const computePercentFromClient = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return null
    const xPct = Math.min(92, Math.max(4, ((clientX - rect.left) / rect.width) * 100))
    const yPct = Math.min(92, Math.max(4, ((clientY - rect.top) / rect.height) * 100))
    return {
      xPct: Math.round(xPct * 100) / 100,
      yPct: Math.round(yPct * 100) / 100,
    }
  }

  const handleSurfaceClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!placingMode || placingMode.busy) return
    const coords = computePercentFromClient(e.clientX, e.clientY)
    if (!coords) return
    setDraftPos((prev) => ({
      xPct: coords.xPct,
      yPct: coords.yPct,
      widthPct: prev?.widthPct ?? 24,
    }))
  }

  const handleDragStart = (e: PointerEvent<HTMLDivElement>) => {
    if (!placingMode || placingMode.busy) return
    e.stopPropagation()
    draggingRef.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleDragMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || !placingMode || placingMode.busy) return
    const coords = computePercentFromClient(e.clientX, e.clientY)
    if (!coords) return
    setDraftPos((prev) => ({
      xPct: coords.xPct,
      yPct: coords.yPct,
      widthPct: prev?.widthPct ?? 24,
    }))
  }

  const handleDragEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const [todayStr] = useState(() => formatDate(new Date().toISOString()))

  return (
    <div className="space-y-2">
      {placingMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-300 bg-brand-50 px-3 py-2 text-xs text-brand-950 print:hidden">
          <div className="flex items-center gap-2">
            <Move className="size-4 shrink-0 text-brand-700" aria-hidden />
            <span>
              <strong>{OFFICIAL_OFFICE_LABELS[placingMode.role]}:</strong>{' '}
              {draftPos
                ? 'Drag to fine-tune position inside your signatory box, then click Stamp Signature.'
                : 'Click directly inside your signatory box on the document below to place your e-signature.'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {draftPos && (
              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-brand-800">
                <span>Size</span>
                <input
                  type="range"
                  min={14}
                  max={40}
                  value={Math.round(draftPos.widthPct)}
                  onChange={(e) =>
                    setDraftPos((prev) =>
                      prev ? { ...prev, widthPct: Number(e.target.value) } : prev,
                    )
                  }
                  className="w-16 accent-brand-700"
                />
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                setDraftPos(null)
                onCancelPlacement()
              }}
              disabled={placingMode.busy}
              className="inline-flex items-center gap-1 rounded-md border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 hover:bg-ink-50"
            >
              <X className="size-3.5" aria-hidden />
              Cancel
            </button>
            <button
              type="button"
              disabled={!draftPos || placingMode.busy}
              onClick={() => {
                if (!draftPos) return
                onConfirmPlacement({
                  attachmentId,
                  page: 1,
                  xPct: draftPos.xPct,
                  yPct: draftPos.yPct,
                  widthPct: draftPos.widthPct,
                })
                setDraftPos(null)
              }}
              className="inline-flex items-center gap-1 rounded-md bg-brand-700 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-800 disabled:opacity-50"
            >
              <Check className="size-3.5" aria-hidden />
              {placingMode.busy ? 'Stamping…' : 'Stamp Signature'}
            </button>
          </div>
        </div>
      )}

      <div ref={containerRef} className="relative w-full">
        {children}

        {/* Persisted signatures placed directly inside the document's signatory boxes */}
        {placedSignatories.map((item) => {
          const p = item.placement!
          return (
            <div
              key={`${item.role}-${p.xPct}-${p.yPct}`}
              style={{
                left: `${p.xPct}%`,
                top: `${p.yPct}%`,
                width: `${p.widthPct}%`,
                transform: 'translate(-50%, -50%)',
              }}
              className="pointer-events-none absolute z-10 flex flex-col items-center text-center select-none"
            >
              {item.signatureUrl && (
                <PlacedSigImage
                  src={item.signatureUrl}
                  alt={`Signature of ${item.signerName || item.officeLabel}`}
                />
              )}
              {item.signerName && (
                <p className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-950 underline underline-offset-2 leading-tight">
                  {item.signerName}
                </p>
              )}
              {item.signedAt && (
                <p className="text-[9px] font-medium text-slate-800 leading-tight">
                  {formatDate(item.signedAt)}
                </p>
              )}
            </div>
          )
        })}

        {/* Transparent interactive click/drag layer ONLY when official is placing their signature */}
        {placingMode && (
          <div
            onClick={handleSurfaceClick}
            className="absolute inset-0 z-20 cursor-crosshair bg-brand-900/5 ring-2 ring-inset ring-brand-500/60"
            role="button"
            tabIndex={0}
            aria-label="Click inside your signatory box to place your electronic signature"
          >
            {draftPos && (
              <div
                onPointerDown={handleDragStart}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onClick={(e) => e.stopPropagation()}
                style={{
                  left: `${draftPos.xPct}%`,
                  top: `${draftPos.yPct}%`,
                  width: `${draftPos.widthPct}%`,
                  transform: 'translate(-50%, -50%)',
                }}
                className="absolute z-30 flex cursor-grab flex-col items-center rounded border-2 border-dashed border-brand-600 bg-white/85 px-2 py-1 text-center shadow-lg active:cursor-grabbing"
              >
                <PlacedSigImage
                  src={placingMode.signatureImage}
                  alt={`Preview signature of ${placingMode.signerName}`}
                />
                <p className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-950 underline underline-offset-2 leading-tight">
                  {placingMode.signerName}
                </p>
                <p className="text-[9px] font-medium text-slate-700 leading-tight">{todayStr}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
