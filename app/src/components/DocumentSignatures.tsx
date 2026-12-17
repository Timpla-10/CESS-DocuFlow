import { AlertCircle, Check, FileSignature, PenLine, Trash2, UploadCloud } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent } from 'react'
import { controlNumber } from '../content/language'
import {
  SIGNATURE_HEIGHT,
  SIGNATURE_WIDTH,
  isSignatureImage,
  signatureHeadingFor,
  signatureRoleLabelFor,
} from '../data/documentSignatures'
import { api } from '../data/store'
import type { DocRecord, DocumentSignature, User } from '../data/types'
import { openStoredFile } from '../lib/storedFiles'
import { formatDate } from '../lib/time'
import { Dialog } from './Dialog'
import { Field, Input } from './form'
import { useToast } from './Toast'
import { Button } from './ui'

export const SIGNATURE_UPLOAD_MB = 3

export async function readSignatureImage(file: File): Promise<string> {
  if (file.size > SIGNATURE_UPLOAD_MB * 1024 * 1024) throw new Error(`Choose an image of ${SIGNATURE_UPLOAD_MB} MB or less.`)
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const isPng = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
  const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
    bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80
  if (!isPng && !isJpeg && !isWebp) throw new Error('Choose a valid PNG, JPEG, or WEBP image.')
  const mime = isPng ? 'image/png' : isJpeg ? 'image/jpeg' : 'image/webp'
  const url = URL.createObjectURL(file.slice(0, file.size, mime))
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('This image could not be opened. Try another PNG, JPEG, or WEBP.') })
    const baseScale = Math.min(1, SIGNATURE_WIDTH / image.naturalWidth, SIGNATURE_HEIGHT / image.naturalHeight)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image preview is unavailable in this browser.')

    // Progressively downscale if a detailed phone photo produces a large lossless PNG
    for (const factor of [1, 0.8, 0.65, 0.5, 0.4]) {
      const scale = baseScale * factor
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const normalized = canvas.toDataURL('image/png')
      if (isSignatureImage(normalized)) return normalized
    }
    throw new Error('This image has too much detail. Crop closer to your signature or draw it directly.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function SignatureImage({ src, alt }: { src: string; alt: string }) {
  const isInline = src.startsWith('data:') || src.startsWith('blob:')
  const [resolved, setResolved] = useState<{ source: string; url: string }>()

  useEffect(() => {
    if (isInline || !src) return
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
  }, [isInline, src])

  const effectiveSrc = isInline ? src : resolved?.source === src ? resolved.url : src
  return (
    <img
      src={effectiveSrc}
      alt={alt}
      className="mx-auto max-h-16 w-auto max-w-[220px] object-contain object-bottom mix-blend-multiply select-none"
    />
  )
}

export function SignatureList({
  signatures,
  doc,
}: {
  signatures: DocumentSignature[]
  doc?: DocRecord
}) {
  return (
    <ul className="grid gap-x-12 gap-y-10 sm:grid-cols-2" aria-label="Document signatories">
      {signatures.map((signature) => {
        const actionLabel = signatureHeadingFor(signature, doc)
        const roleLabel = signatureRoleLabelFor(signature, doc)
        const printedName = signature.signerName?.trim()
        return (
          <li
            key={signature.id}
            className="min-w-0 w-64 max-w-full break-inside-avoid text-slate-900"
          >
            <p className="text-xs font-normal text-slate-900">{actionLabel}</p>
            <div className="mt-2 flex w-full flex-col items-center">
              <div className="flex h-16 w-full items-end justify-center pb-0.5">
                <SignatureImage
                  src={signature.image}
                  alt={`Signature of ${printedName || roleLabel}`}
                />
              </div>
              {printedName && (
                <p className="w-full pb-0.5 text-center text-xs font-bold uppercase tracking-wide text-slate-950">
                  {printedName}
                </p>
              )}
              <div className="w-full border-b border-slate-900" aria-hidden="true" />
              <p className="mt-1.5 w-full text-center text-xs font-normal text-slate-900">
                {roleLabel}
              </p>
            </div>
            <p className="mt-3 text-xs text-slate-900">
              <span>Date Signed: </span>
              <span className="inline-block min-w-[148px] border-b border-slate-900 px-1.5 pb-0.5">
                <time dateTime={signature.signedAt}>{formatDate(signature.signedAt)}</time>
              </span>
            </p>
          </li>
        )
      })}
    </ul>
  )
}

export function SignDocumentDialog({
  doc,
  user,
  onClose,
  zIndexClass,
}: {
  doc: DocRecord
  user: User
  onClose: () => void
  zIndexClass?: string
}) {
  const toast = useToast()
  const [target] = useState(() => ({ id: doc.id, revision: doc.revision, control: controlNumber(doc) }))
  const [mode, setMode] = useState<'saved' | 'draw' | 'upload'>(user.signatureImage ? 'saved' : 'draw')
  const [drawing, setDrawing] = useState('')
  const [uploaded, setUploaded] = useState('')
  const [saveToProfile, setSaveToProfile] = useState(true)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const activePointer = useRef<number | null>(null)
  const lastPoint = useRef<{ x: number; y: number } | null>(null)
  const image = mode === 'saved' ? (user.signatureImage ?? '') : mode === 'draw' ? drawing : uploaded
  const locked = reading || busy

  function draw(event: PointerEvent<HTMLCanvasElement>, start = false) {
    const pad = event.currentTarget
    if (locked || (start && (activePointer.current !== null || event.button !== 0)) || (!start && activePointer.current !== event.pointerId)) return
    const context = pad.getContext('2d')
    if (!context) {
      setError('The drawing pad is unavailable. Upload a signature image to continue.')
      return
    }
    const bounds = pad.getBoundingClientRect()
    const point = { x: (event.clientX - bounds.left) * pad.width / bounds.width, y: (event.clientY - bounds.top) * pad.height / bounds.height }
    context.strokeStyle = context.fillStyle = '#191970'
    context.lineWidth = 5
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.beginPath()
    if (start) {
      setError('')
      activePointer.current = event.pointerId
      pad.setPointerCapture(event.pointerId)
      context.arc(point.x, point.y, 2.5, 0, Math.PI * 2)
      context.fill()
    } else if (lastPoint.current) {
      context.moveTo(lastPoint.current.x, lastPoint.current.y)
      context.lineTo(point.x, point.y)
      context.stroke()
    }
    lastPoint.current = point
  }

  function finishStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (activePointer.current !== event.pointerId) return
    activePointer.current = null
    lastPoint.current = null
    setDrawing(event.currentTarget.toDataURL('image/png'))
  }

  async function upload(file: File | undefined) {
    setError('')
    setUploaded('')
    if (!file) return
    setReading(true)
    try {
      setUploaded(await readSignatureImage(file))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read the signature image.')
    } finally {
      setReading(false)
    }
  }

  async function sign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked) return
    if (!image) {
      setError('Draw or upload a signature before applying it.')
      return
    }
    setError('')
    setBusy(true)
    try {
      await api.signDocument(user, target.id, { revision: target.revision, image })
      if (mode !== 'saved' && saveToProfile) {
        try {
          await api.updateUserSignature(user, image)
        } catch (profileErr: unknown) {
          const profileMsg =
            profileErr instanceof Error
              ? profileErr.message
              : 'Could not save a copy to your profile settings.'
          toast.info('Signature Applied (Profile Save Skipped)', profileMsg)
        }
      }
      toast.success('Signature applied', `Recorded for ${target.control}.`)
      onClose()
      requestAnimationFrame(() => document.getElementById('document-signatures')?.focus())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to apply the signature. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} busy={locked} zIndexClass={zIndexClass} title="Apply electronic signature" description={`Sign ${target.control} as ${user.name}. The system records your name, office, and time of signing.`} footer={(
      <>
        <Button onClick={onClose} disabled={locked} variant="secondary">Cancel</Button>
        <Button type="submit" form="apply-document-signature" icon={PenLine} loading={busy} loadingText="Applying signature…" disabled={reading}>Apply signature</Button>
      </>
    )}>
      <form id="apply-document-signature" onSubmit={sign} className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Signature method">
          {user.signatureImage && (
            <Button data-autofocus variant={mode === 'saved' ? 'primary' : 'secondary'} aria-pressed={mode === 'saved'} disabled={locked} onClick={() => { setMode('saved'); setError('') }}>Use saved e-signature</Button>
          )}
          <Button data-autofocus={!user.signatureImage || undefined} variant={mode === 'draw' ? 'primary' : 'secondary'} aria-pressed={mode === 'draw'} disabled={locked} onClick={() => { setMode('draw'); setError('') }}>Draw signature</Button>
          <Button variant={mode === 'upload' ? 'primary' : 'secondary'} aria-pressed={mode === 'upload'} disabled={locked} onClick={() => { setMode('upload'); setError('') }}>Upload image</Button>
        </div>
        {mode !== 'saved' && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-700">
            <input
              type="checkbox"
              checked={saveToProfile}
              onChange={(e) => setSaveToProfile(e.target.checked)}
              className="accent-brand-700"
            />
            <span>Save this e-signature to my account for future document approvals</span>
          </label>
        )}
        <div hidden={mode !== 'draw'} className="space-y-2">
          <p className="text-sm text-ink-700">Use a mouse, finger, or stylus on the pad. You can also upload an image.</p>
          <div className="overflow-hidden rounded-lg border border-ink-300 bg-white">
            <canvas
              ref={canvas}
              width={SIGNATURE_WIDTH}
              height={SIGNATURE_HEIGHT}
              aria-label="Signature drawing pad"
              className="block h-auto min-h-26 w-full touch-none cursor-crosshair"
              onPointerDown={(event) => draw(event, true)}
              onPointerMove={(event) => draw(event)}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              onLostPointerCapture={finishStroke}
            />
          </div>
          <Button variant="ghost" size="sm" disabled={locked || !drawing} onClick={() => {
            const pad = canvas.current
            if (pad) pad.getContext('2d')?.clearRect(0, 0, pad.width, pad.height)
            setDrawing('')
            setError('')
          }}>Clear drawing</Button>
        </div>
        {mode === 'upload' && <Field label="Signature image" required hint={`PNG, JPEG, or WEBP, up to ${SIGNATURE_UPLOAD_MB} MB.`}>
          <Input type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" className="h-auto py-2" disabled={locked} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = '' }} />
        </Field>}
        <div className="rounded-lg border border-ink-200 bg-ink-50 p-3">
          <p className="text-sm font-semibold text-ink-900">Signature preview</p>
          {reading ? <p className="mt-2 text-sm text-ink-700" role="status">Preparing image…</p> : image ? (
            <img src={image} alt="Preview of your electronic signature" className="mt-2 max-h-24 max-w-full rounded-md bg-white object-contain" />
          ) : <p className="mt-2 text-sm text-ink-600">Draw or upload a signature to preview it here.</p>}
        </div>
        {error && <p role="alert" className="flex items-start gap-2 rounded-lg bg-danger-50 p-3 text-sm text-danger-800"><AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />{error}</p>}
      </form>
    </Dialog>
  )
}

/** Button for approvers and faculty to upload/replace their saved electronic signature. */
export function UploadUserSignatureButton({
  user,
  compact = false,
  onUploaded,
}: {
  user: User
  compact?: boolean
  onUploaded?: (image: string) => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const handleChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const normalized = await readSignatureImage(file)
      await api.updateUserSignature(user, normalized)
      onUploaded?.(normalized)
      toast.success('E-Signature Saved', 'Your electronic signature has been uploaded and saved to your account.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to upload signature image.'
      toast.error('Upload Failed', msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <label
      className={
        compact
          ? 'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1.5 text-xs font-bold text-brand-800 transition hover:bg-brand-100 active:scale-95'
          : 'inline-flex cursor-pointer items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-2 text-xs font-bold text-brand-800 shadow-2xs transition hover:bg-brand-100 active:scale-95'
      }
    >
      <UploadCloud className="size-4 shrink-0" aria-hidden />
      <span>{busy ? 'Uploading…' : user.signatureImage ? 'Replace E-Signature' : 'Upload E-Signature'}</span>
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
        className="sr-only"
        onChange={handleChange}
        disabled={busy}
      />
    </label>
  )
}

/** Reusable Wet Signature vs Electronic Signature selector used when approving or endorsing documents. */
export function SignatureMethodSelector({
  user,
  method,
  onMethodChange,
  error,
}: {
  user: User
  method: 'wet' | 'electronic'
  onMethodChange: (next: 'wet' | 'electronic') => void
  error?: string
}) {
  const toast = useToast()
  return (
    <div className="space-y-3 rounded-xl border border-ink-200 bg-ink-50/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-ink-600">
          Signature Method <span className="text-danger-600">*</span>
        </p>
        <span className="text-[11px] text-ink-500">Choose how you are signing this approval</span>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2" role="radiogroup" aria-label="Signature Method">
        <button
          type="button"
          role="radio"
          aria-checked={method === 'wet'}
          onClick={() => onMethodChange('wet')}
          className={`relative flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all ${
            method === 'wet'
              ? 'border-brand-700 bg-white ring-2 ring-brand-600/30 shadow-2xs'
              : 'border-ink-200 bg-white/70 hover:border-brand-300'
          }`}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-ink-100 text-ink-700">
            <PenLine className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 pr-5">
            <span className="block text-xs font-bold text-ink-950">Wet Signature</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-ink-600">
              Sign the printed hardcopy manually with ink.
            </span>
          </span>
          {method === 'wet' && (
            <span className="absolute right-2.5 top-2.5 grid size-4 place-items-center rounded-full bg-brand-700 text-white">
              <Check className="size-2.5" strokeWidth={3} aria-hidden />
            </span>
          )}
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={method === 'electronic'}
          onClick={() => onMethodChange('electronic')}
          className={`relative flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all ${
            method === 'electronic'
              ? 'border-brand-700 bg-white ring-2 ring-brand-600/30 shadow-2xs'
              : 'border-ink-200 bg-white/70 hover:border-brand-300'
          }`}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700">
            <FileSignature className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 pr-5">
            <span className="block text-xs font-bold text-ink-950">Electronic Signature (E-Signature)</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-ink-600">
              Attach your uploaded e-signature digitally to this document.
            </span>
          </span>
          {method === 'electronic' && (
            <span className="absolute right-2.5 top-2.5 grid size-4 place-items-center rounded-full bg-brand-700 text-white">
              <Check className="size-2.5" strokeWidth={3} aria-hidden />
            </span>
          )}
        </button>
      </div>

      {method === 'electronic' && (
        <div className="rounded-lg border border-ink-200 bg-white p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-800">Your E-Signature</span>
            <div className="flex items-center gap-1.5">
              <UploadUserSignatureButton user={user} compact />
              {user.signatureImage && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={Trash2}
                  onClick={async () => {
                    try {
                      await api.updateUserSignature(user, null)
                      toast.info('E-Signature Removed', 'Your saved electronic signature was cleared.')
                    } catch (err: unknown) {
                      toast.error('Removal Failed', err instanceof Error ? err.message : 'Unable to clear e-signature.')
                    }
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          </div>
          {user.signatureImage ? (
            <div className="rounded-md border border-dashed border-ink-200 bg-ink-50/60 p-2.5">
              <img
                src={user.signatureImage}
                alt={`Electronic signature of ${user.name}`}
                className="h-14 max-w-full object-contain object-left"
              />
            </div>
          ) : (
            <p className="text-xs text-amber-800 bg-amber-50 rounded-md px-2.5 py-2 ring-1 ring-inset ring-amber-200">
              No e-signature uploaded yet. Click <strong>Upload E-Signature</strong> above (PNG or JPG, up to {SIGNATURE_UPLOAD_MB} MB) to attach your electronic signature.
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-danger-700">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      )}
    </div>
  )
}
