import { FriendlyError } from '../content/language'
import { API_BASE_URL, apiFetch, assertApiConfigured } from './authApi'
import { browserRequest } from './browserStorage'

const files = { database: 'docuflow-uploads', collection: 'files', keyPath: 'id' }
const localPrefix = 'docuflow-file:'

export async function saveUploadedFile(file: File): Promise<string> {
  const id = crypto.randomUUID()
  await browserRequest(files, 'readwrite', (store) => store.put({ id, file }))
  return localPrefix + id
}

/**
 * Uploads a document folder template (.doc/.docx) or required form attachment (.pdf/.doc/.docx)
 * to the backend server so authorized requesters across sessions can download it.
 */
export async function uploadDocumentTypeFile(
  file: File,
  kind: 'template' | 'requirement',
): Promise<{ fileName: string; fileUrl: string }> {
  assertApiConfigured()
  const form = new FormData()
  form.append('file', file)
  form.append('fileName', file.name)
  form.append('mimeType', file.type)
  form.append('kind', kind)

  let response: Response
  try {
    response = await apiFetch('/api/document-types/files', { method: 'POST', body: form })
  } catch {
    throw new FriendlyError('DocuFlow could not reach the file server. Check the backend connection and try again.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || typeof payload?.fileUrl !== 'string' || !payload.fileUrl) {
    throw new FriendlyError(typeof payload?.error === 'string'
      ? payload.error
      : 'The server could not save this file. Check the backend deployment and try again.')
  }
  return { fileName: payload.fileName || file.name, fileUrl: payload.fileUrl }
}

export async function uploadDirectorySyllabus(
  file: File,
  details: {
    subjectCode: string
    subjectName?: string
    facultyId?: string
    academicYear?: string
    semester?: string
    description?: string
  },
): Promise<{ id: string; fileName: string; fileUrl: string; downloadUrl?: string; previewUrl?: string }> {
  assertApiConfigured()
  const form = new FormData()
  form.append('file', file)
  form.append('subjectCode', details.subjectCode)
  if (details.subjectName) form.append('subjectName', details.subjectName)
  if (details.facultyId) form.append('facultyId', details.facultyId)
  if (details.academicYear) form.append('academicYear', details.academicYear)
  if (details.semester) form.append('semester', details.semester)
  if (details.description) form.append('description', details.description)

  let response: Response
  try {
    response = await apiFetch('/api/directory/syllabi', { method: 'POST', body: form })
  } catch {
    throw new FriendlyError('DocuFlow could not reach the server. Try again later.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.syllabus) {
    throw new FriendlyError(typeof payload?.error === 'string'
      ? payload.error
      : 'DocuFlow could not save the syllabus. Check that the API server is up to date.')
  }
  return payload.syllabus as { id: string; fileName: string; fileUrl: string; downloadUrl?: string; previewUrl?: string }
}

function isProtectedApiPath(source: string): string | null {
  if (source.startsWith('/api/')) return source
  if (API_BASE_URL && source.startsWith(`${API_BASE_URL}/api/`)) {
    return source.slice(API_BASE_URL.length)
  }
  return null
}

export async function openStoredFile(source?: string): Promise<{ url: string; release: () => void }> {
  if (source?.startsWith(localPrefix)) {
    const entry = await browserRequest<{ file: Blob } | undefined>(files, 'readonly', (store) => store.get(source.slice(localPrefix.length)))
    if (entry?.file) {
      const url = URL.createObjectURL(entry.file)
      return { url, release: () => URL.revokeObjectURL(url) }
    }
  } else if (source) {
    const apiPath = isProtectedApiPath(source)
    if (apiPath) {
      const response = await apiFetch(apiPath)
      if (!response.ok) {
        const payload = await response.json().catch(() => null)
        throw new FriendlyError(payload?.error || 'The requested file is unavailable or access is denied.')
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      return { url, release: () => URL.revokeObjectURL(url) }
    }
    const url = new URL(source, window.location.origin)
    if (['https:', 'http:', 'blob:'].includes(url.protocol)) return { url: url.href, release: () => {} }
  }
  throw new FriendlyError('The original file is unavailable.')
}

export async function downloadStoredFile(source?: string, name?: string): Promise<void> {
  const { url, release } = await openStoredFile(source)
  const link = document.createElement('a')
  link.href = url
  link.download = name ?? ''
  link.target = '_blank'
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(release, 30_000)
}
