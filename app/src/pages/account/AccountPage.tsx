import { Bell, Camera, FileSignature, KeyRound, LogOut, Save, Shield, Trash2 } from 'lucide-react'
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useSession, useUser } from '../../app/session'
import { UploadUserSignatureButton } from '../../components/DocumentSignatures'
import { Field, Input } from '../../components/form'
import { useToast } from '../../components/Toast'
import { Avatar, Badge, Button, Card, CardHeader, DefinitionList, PageHeader } from '../../components/ui'
import { NOTIFICATION_PREF_LABEL, ROLE_LABEL } from '../../content/language'
import { api } from '../../data/store'
import type { NotificationPreference } from '../../data/types'

const PREF_OPTIONS: {
  value: NotificationPreference
  title: string
  description: string
}[] = [
  {
    value: 'both',
    title: 'Both External Email and In-System Notifications (Recommended)',
    description:
      'Receive alerts in your @msunaawan.edu.ph university email inbox and inside the DocuFlow notification bell.',
  },
  {
    value: 'email_only',
    title: 'External University Email Only',
    description:
      'Send alerts only to your @msunaawan.edu.ph email address (in-system bell alerts will be muted).',
  },
  {
    value: 'in_system_only',
    title: 'In-System Notifications Only',
    description:
      'Show alerts only inside the CESS DocuFlow notification center without sending external emails.',
  },
]

export function AccountPage() {
  const user = useUser()
  const { signOut } = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()

  const [draftPref, setDraftPref] = useState<{ base?: NotificationPreference; value: NotificationPreference } | null>(null)
  const notifPref =
    draftPref && draftPref.base === user.notificationPreference
      ? draftPref.value
      : (user.notificationPreference ?? 'both')

  useEffect(() => {
    if (location.hash === '#notification-preferences') {
      document.getElementById('notification-preferences')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [location.hash])
  const [notifBusy, setNotifBusy] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [sigBusy, setSigBusy] = useState(false)

  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwBusy, setPwBusy] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{ currentPw?: string; newPw?: string; confirmPw?: string }>({})

  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      toast.error('Invalid File Type', 'Please upload a PNG, JPG, or WEBP image.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Image Too Large', 'Please choose an image smaller than 5 MB.')
      return
    }
    setAvatarBusy(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('Could not read image file.'))
        reader.onload = () => {
          const img = new Image()
          img.onerror = () => reject(new Error('Invalid image file.'))
          img.onload = () => {
            const size = 256
            const canvas = document.createElement('canvas')
            canvas.width = size
            canvas.height = size
            const ctx = canvas.getContext('2d')
            if (!ctx) {
              resolve(String(reader.result))
              return
            }
            const minSide = Math.min(img.width, img.height)
            const sx = (img.width - minSide) / 2
            const sy = (img.height - minSide) / 2
            ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size)
            resolve(canvas.toDataURL('image/jpeg', 0.85))
          }
          img.src = String(reader.result)
        }
        reader.readAsDataURL(file)
      })
      await api.updateProfilePicture(user, dataUrl)
      toast.success('Profile Picture Updated', 'Your new profile picture has been saved.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to upload profile picture.'
      toast.error('Upload Failed', msg)
    } finally {
      setAvatarBusy(false)
    }
  }

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true)
    try {
      await api.updateProfilePicture(user, null)
      toast.info('Profile Picture Removed', 'Your avatar has been reset to your initials.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to remove profile picture.'
      toast.error('Removal Failed', msg)
    } finally {
      setAvatarBusy(false)
    }
  }

  const handleSaveNotifPref = async (e: FormEvent) => {
    e.preventDefault()
    setNotifBusy(true)
    try {
      await api.updateNotificationPreference(user, notifPref)
      setDraftPref(null)
      toast.success('Notification Preferences Saved', `Delivery mode updated to: ${NOTIFICATION_PREF_LABEL[notifPref]}.`)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to update preferences.'
      toast.error('Update Failed', msg)
    } finally {
      setNotifBusy(false)
    }
  }

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const errs: { currentPw?: string; newPw?: string; confirmPw?: string } = {}
    if (!currentPw) {
      errs.currentPw = 'Please enter your current password.'
    }
    if (!newPw) {
      errs.newPw = 'Please enter your new password.'
    } else if (newPw.length < 8) {
      errs.newPw = 'Your new password must be at least 8 characters long.'
    }
    if (!confirmPw) {
      errs.confirmPw = 'Please re-enter your new password.'
    } else if (newPw && newPw !== confirmPw) {
      errs.confirmPw = 'The new passwords you entered do not match.'
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs)
      setPwError(Object.values(errs)[0])
      return
    }

    setFieldErrors({})
    setPwBusy(true)
    setPwError(null)
    try {
      await api.changePassword(currentPw, newPw, confirmPw)
      setCurrentPw('')
      setNewPw('')
      setConfirmPw('')
      toast.success('Password Updated', 'Your account password has been changed successfully.')
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to change your password.')
    } finally {
      setPwBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <PageHeader
        eyebrow="My Account"
        title="Account & Notification Settings"
        description="View your university account details, toggle your hybrid notification preferences, and update your security settings."
      />

      {/* Profile Overview */}
      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink-100 pb-6">
          <div className="flex items-center gap-4 min-w-0">
            <Avatar name={user.name} src={user.avatarUrl} size="lg" className="size-16 text-lg" />
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-ink-900">{user.name}</h2>
              <p className="text-sm text-ink-600 wrap-anywhere">{user.email}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge tone="brand">{ROLE_LABEL[user.role]}</Badge>
                {user.role === 'ids_principal' && (
                  <Badge tone="warning">🏫 IDS Principal</Badge>
                )}
                {user.role === 'faculty' && (
                  <Badge tone={user.origin === 'IDS' ? 'warning' : 'brand'}>
                    {user.origin === 'IDS' ? '🏫 IDS Faculty' : '🏛️ CESS Faculty'}
                  </Badge>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {user.role === 'faculty' && (
              <Button type="button" size="sm" variant="secondary" onClick={() => navigate('/app/faculty-profile?edit=profile')}>
                Edit Faculty Profile
              </Button>
            )}
            <label
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-2 text-xs font-bold text-brand-800 shadow-2xs transition hover:bg-brand-100 active:scale-95"
            >
              <Camera className="size-4" aria-hidden />
              <span>{avatarBusy ? 'Uploading…' : user.avatarUrl ? 'Change Photo' : 'Upload Photo'}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={handleAvatarUpload}
                disabled={avatarBusy}
              />
            </label>
            {user.avatarUrl && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                icon={Trash2}
                onClick={handleRemoveAvatar}
                disabled={avatarBusy}
              >
                Remove
              </Button>
            )}
          </div>
        </div>

        <div className="mt-6">
          <DefinitionList
            items={[
              { label: 'Full Name', value: user.name },
              { label: 'Role & Responsibilities', value: ROLE_LABEL[user.role] },
              ...(user.role === 'ids_principal'
                ? [
                    {
                      label: 'Unit Affiliation',
                      value: 'IDS Administration & Faculty (Integrated Developmental School)',
                    },
                    {
                      label: 'Document Submission Route',
                      value: 'Direct College Review (Secretary → Chairperson → Dean → Release)',
                    },
                  ]
                : user.role === 'faculty'
                ? [
                    {
                      label: 'Faculty Unit Affiliation',
                      value:
                        user.origin === 'IDS'
                          ? 'IDS Faculty (Integrated Developmental School)'
                          : 'CESS Faculty (College of Education and Social Sciences)',
                    },
                    {
                      label: 'Designated Document Route',
                      value:
                        user.origin === 'IDS'
                          ? 'Includes IDS Principal Review (Secretary → Chairperson → IDS Principal → Dean → Release)'
                          : 'Standard College Review (Secretary → Chairperson → Dean → Release)',
                    },
                  ]
                : []),
              { label: 'Department / Academic Program', value: user.department },
              { label: 'Official Position', value: user.position },
              { label: 'University Email', value: user.email },
              {
                label: 'Notification Delivery Mode',
                value: NOTIFICATION_PREF_LABEL[user.notificationPreference ?? 'both'],
              },
            ]}
          />
        </div>
      </Card>

      {/* Electronic Signature Upload (Approvers & Faculty) */}
      {user.role !== 'student' && (
        <Card className="p-6">
          <CardHeader
            icon={FileSignature}
            title="Electronic Signature (E-Signature)"
            description="Upload your electronic signature image (PNG or JPG) to use when approving or endorsing documents digitally."
          />

          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <UploadUserSignatureButton user={user} />
              {user.signatureImage && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  icon={Trash2}
                  disabled={sigBusy}
                  onClick={async () => {
                    setSigBusy(true)
                    try {
                      await api.updateUserSignature(user, null)
                      toast.info('E-Signature Removed', 'Your saved electronic signature has been removed.')
                    } catch (err: unknown) {
                      const msg = err instanceof Error ? err.message : 'Unable to remove e-signature.'
                      toast.error('Removal Failed', msg)
                    } finally {
                      setSigBusy(false)
                    }
                  }}
                >
                  Remove E-Signature
                </Button>
              )}
            </div>

            {user.signatureImage ? (
              <div className="rounded-xl border border-dashed border-ink-200 bg-ink-50/70 p-4">
                <p className="mb-2 text-xs font-semibold text-ink-600">Saved E-Signature Preview</p>
                <img
                  src={user.signatureImage}
                  alt={`Electronic signature of ${user.name}`}
                  className="h-20 max-w-full rounded-md bg-white p-2 object-contain object-left ring-1 ring-ink-100"
                />
              </div>
            ) : (
              <p className="rounded-xl bg-ink-50 p-3.5 text-xs text-ink-600 ring-1 ring-inset ring-ink-200/70">
                No e-signature uploaded yet. Upload a PNG or JPEG image of your signature so you can choose between wet signature and electronic signature when approving documents.
              </p>
            )}
          </div>
        </Card>
      )}

      {/* Hybrid Notification Preferences */}
      <Card id="notification-preferences" className="scroll-mt-20 p-6">
        <CardHeader
          icon={Bell}
          title="Hybrid Notification Preferences"
          description="Choose how you want to receive alerts when a document is returned, ready for release, or pending for 3 days."
        />

        <form onSubmit={handleSaveNotifPref} className="mt-5 space-y-4">
          <div className="space-y-3" role="radiogroup" aria-label="Notification channel preference">
            {PREF_OPTIONS.map((opt) => {
              const selected = notifPref === opt.value
              return (
                <label
                  key={opt.value}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-all ${
                    selected
                      ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-500'
                      : 'border-ink-200 bg-white hover:border-brand-200'
                  }`}
                >
                  <input
                    type="radio"
                    name="notif-pref"
                    value={opt.value}
                    checked={selected}
                    onChange={() => setDraftPref({ base: user.notificationPreference, value: opt.value })}
                    className="mt-1 size-4 shrink-0 cursor-pointer accent-brand-600"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink-900">{opt.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-ink-600">{opt.description}</p>
                  </div>
                </label>
              )
            })}
          </div>

          <div className="pt-2">
            <Button type="submit" loading={notifBusy} loadingText="Saving…" icon={Save}>
              Save Notification Preference
            </Button>
          </div>
        </form>
      </Card>

      {/* Change Password Form */}
      <Card className="p-6">
        <CardHeader
          icon={KeyRound}
          title="Change Password"
          description="Update your password to keep your DocuFlow account and document history safe."
        />

        <form onSubmit={handlePasswordSubmit} noValidate className="mt-6 max-w-md space-y-4">
          {pwError && (
            <div className="rounded-lg bg-danger-50 p-3 text-sm font-medium text-danger-700 ring-1 ring-inset ring-danger-100">
              {pwError}
            </div>
          )}

          <Field label="Current Password" required error={fieldErrors.currentPw}>
            <Input
              type="password"
              autoComplete="current-password"
              value={currentPw}
              onChange={(e) => {
                setCurrentPw(e.target.value)
                if (fieldErrors.currentPw) setFieldErrors((p) => ({ ...p, currentPw: undefined }))
              }}
              placeholder="Enter current password"
            />
          </Field>

          <Field label="New Password" required hint="Must be at least 8 characters." error={fieldErrors.newPw}>
            <Input
              type="password"
              autoComplete="new-password"
              value={newPw}
              onChange={(e) => {
                setNewPw(e.target.value)
                if (fieldErrors.newPw) setFieldErrors((p) => ({ ...p, newPw: undefined }))
              }}
              placeholder="Enter new password"
            />
          </Field>

          <Field label="Confirm New Password" required error={fieldErrors.confirmPw}>
            <Input
              type="password"
              autoComplete="new-password"
              value={confirmPw}
              onChange={(e) => {
                setConfirmPw(e.target.value)
                if (fieldErrors.confirmPw) setFieldErrors((p) => ({ ...p, confirmPw: undefined }))
              }}
              placeholder="Re-enter new password"
            />
          </Field>

          <div className="pt-2">
            <Button type="submit" loading={pwBusy} loadingText="Updating Password…">
              Save New Password
            </Button>
          </div>
        </form>
      </Card>

      {/* Session & Security */}
      <Card className="p-6">
        <CardHeader
          icon={Shield}
          title="Active Session & Sign Out"
          description="End your active session securely on this workstation."
        />
        <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-xl border border-ink-100 bg-ink-50/50 p-4 sm:flex-row sm:items-center">
          <div>
            <p className="text-sm font-bold text-ink-900">Current Workstation Session</p>
            <p className="mt-0.5 text-xs text-ink-500">
              Signed in as {user.email} · Automatically expires after 30 minutes of inactivity.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              navigate('/sign-in', { replace: true, state: { signedOut: true } })
              signOut()
            }}
            className="inline-flex items-center gap-2 rounded-xl border border-danger-200 bg-white px-4 py-2 text-xs font-bold text-danger-700 shadow-2xs transition-all hover:bg-danger-50 hover:border-danger-300 active:scale-95 cursor-pointer"
          >
            <LogOut className="size-4" aria-hidden="true" />
            <span>Sign Out Securely</span>
          </button>
        </div>
      </Card>
    </div>
  )
}
