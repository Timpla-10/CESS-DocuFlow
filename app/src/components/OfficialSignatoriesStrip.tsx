import { CheckCircle2, Clock, FileSignature } from 'lucide-react'
import { useEffect, useState } from 'react'
import { openStoredFile } from '../lib/storedFiles'
import { formatDate } from '../lib/time'
import type { OfficialSignatoryItem } from '../lib/useDocumentSignatories'

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i

function OfficialSigImg({ src, alt }: { src: string; alt: string }) {
  const isSafeData = SAFE_DATA_IMAGE_RE.test(src.trim().replace(/\s+/g, ''))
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

  const effectiveSrc = isSafeData ? src.trim().replace(/\s+/g, '') : isBlob ? src : resolved?.source === src ? resolved.url : ''
  if (!effectiveSrc) return null

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      className="max-h-12 max-w-[180px] object-contain object-bottom mix-blend-multiply select-none"
    />
  )
}

function headingForRole(role: OfficialSignatoryItem['role']): string {
  if (role === 'dean') return 'Approved by'
  if (role === 'chairperson') return 'Reviewed / Endorsed by'
  return 'Verified by'
}

export function OfficialSignatoriesStrip({
  signatories,
  title = 'CESS Official Signatories (Sec. · Dept. Chair · Dean)',
  compact = false,
  className = '',
}: {
  signatories?: OfficialSignatoryItem[] | null
  title?: string
  compact?: boolean
  className?: string
}) {
  if (!signatories || signatories.length === 0) return null

  const signedCount = signatories.filter((s) => s.status === 'signed').length

  return (
    <div
      className={`rounded-xl border border-ink-200 bg-ink-50/70 ${compact ? 'p-3' : 'p-4'} ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200/80 pb-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-ink-900">
          <FileSignature className="size-3.5 text-brand-700" aria-hidden />
          <span>{title}</span>
        </div>
        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-ink-700 ring-1 ring-ink-200">
          {signedCount} of {signatories.length} E-Signed
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {signatories.map((item) => {
          const isSigned = item.status === 'signed'
          return (
            <div
              key={item.role}
              className={`rounded-lg border px-3 py-2.5 ${
                isSigned
                  ? 'border-emerald-200 bg-white'
                  : 'border-dashed border-ink-300 bg-white/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-500">
                  {headingForRole(item.role)}
                </p>
                {isSigned ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    <CheckCircle2 className="size-3" aria-hidden />
                    Signed
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    <Clock className="size-3" aria-hidden />
                    Pending
                  </span>
                )}
              </div>

              {isSigned ? (
                <div className="mt-2 flex flex-col items-start">
                  {item.signatureUrl && (
                    <div className="flex min-h-[42px] items-end pb-0.5">
                      <OfficialSigImg
                        src={item.signatureUrl}
                        alt={`E-Signature of ${item.signerName || item.officeLabel}`}
                      />
                    </div>
                  )}
                  {item.signerName && (
                    <p className="text-xs font-bold uppercase tracking-wide text-ink-950 underline underline-offset-2">
                      {item.signerName}
                    </p>
                  )}
                  <p className="text-[11px] text-ink-600">{item.officeLabel}</p>
                  {item.signedAt && (
                    <p className="mt-0.5 text-[10px] text-ink-500">
                      Date Signed: {formatDate(item.signedAt)}
                    </p>
                  )}
                </div>
              ) : (
                <div className="mt-2 space-y-1">
                  <div className="h-8 border-b border-dashed border-ink-300" aria-hidden />
                  <p className="text-[11px] font-semibold text-ink-700">{item.officeLabel}</p>
                  <p className="text-[10px] text-ink-500">
                    {item.source === 'docx'
                      ? 'Detected in document · awaiting e-signature'
                      : 'Required in route · awaiting e-signature'}
                  </p>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
