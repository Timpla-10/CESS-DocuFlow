import type { DocxPreparedBy } from './DocxViewer'

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i

function sanitizePreparedByData(preparedBy?: DocxPreparedBy | null): { name: string; signatureUrl: string | null } | null {
  if (!preparedBy) return null
  const name = (preparedBy.name ?? '').trim()
  const rawSig = (preparedBy.signatureUrl ?? '').trim().replace(/\s+/g, '')
  const signatureUrl = rawSig && SAFE_DATA_IMAGE_RE.test(rawSig) ? rawSig : null
  if (!name && !signatureUrl) return null
  return { name, signatureUrl }
}

export function PreparedByBanner({
  preparedBy,
  label = 'Prepared by',
  roleLabel = 'Faculty',
  className = '',
}: {
  preparedBy?: DocxPreparedBy | null
  label?: string
  roleLabel?: string
  className?: string
}) {
  const safe = sanitizePreparedByData(preparedBy)
  if (!safe) return null

  return (
    <div className={`rounded-lg border border-ink-200 bg-ink-50/70 px-4 py-3 ${className}`.trim()}>
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">{label}</p>
      <div className="mt-1.5 flex flex-col items-start">
        {safe.signatureUrl && (
          <img
            src={safe.signatureUrl}
            alt={`Signature of ${safe.name || roleLabel}`}
            className="max-h-14 max-w-[200px] object-contain mix-blend-multiply"
          />
        )}
        {safe.name && (
          <p className="text-xs font-bold uppercase tracking-wide text-ink-950 underline underline-offset-2">
            {safe.name}
          </p>
        )}
        <p className="text-[11px] text-ink-600">{roleLabel}</p>
      </div>
    </div>
  )
}
