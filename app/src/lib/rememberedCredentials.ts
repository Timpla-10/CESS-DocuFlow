/**
 * Encrypted local credential recall for "Remember me" on the Sign In page.
 *
 * Uses Web Crypto API (AES-GCM 256-bit) with a non-extractable CryptoKey stored
 * in IndexedDB so passwords are never stored in plaintext in localStorage.
 * Cleared immediately whenever the user unchecks "Remember me" or signs in
 * without "Remember me" enabled.
 */

const REMEMBERED_EMAIL_KEY = 'docuflow.remembered-email'
const REMEMBER_ME_PREF_KEY = 'docuflow.remember-me'
const REMEMBERED_CREDENTIAL_KEY = 'docuflow.remembered-credential'

const IDB_NAME = 'docuflow.credential-vault'
const IDB_STORE = 'keys'
const IDB_KEY_ID = 'remember-me-aes-gcm'

interface StoredEncryptedPayload {
  v: 1
  iv: string
  ct: string
}

export interface RememberedCredential {
  email: string
  password: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function openKeyDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function getStoredCryptoKey(): Promise<CryptoKey | null> {
  const db = await openKeyDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY_ID)
      req.onsuccess = () => resolve((req.result as CryptoKey | undefined) ?? null)
      req.onerror = () => resolve(null)
      tx.oncomplete = () => db.close()
      tx.onerror = () => db.close()
    } catch {
      db.close()
      resolve(null)
    }
  })
}

async function getOrCreateCryptoKey(): Promise<CryptoKey | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null
  const existing = await getStoredCryptoKey()
  if (existing) return existing
  const db = await openKeyDb()
  if (!db) return null
  try {
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false, // Non-extractable key
      ['encrypt', 'decrypt'],
    )
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(key, IDB_KEY_ID)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    })
    return key
  } catch {
    db.close()
    return null
  }
}

async function deleteStoredCryptoKey(): Promise<void> {
  const db = await openKeyDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).delete(IDB_KEY_ID)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

export function readRememberedEmail(): string {
  try {
    return localStorage.getItem(REMEMBERED_EMAIL_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function readRememberMePref(): boolean {
  try {
    const stored = localStorage.getItem(REMEMBER_ME_PREF_KEY)
    if (stored === '0' || stored === 'false') return false
    if (stored === '1' || stored === 'true') return true
    return true
  } catch {
    return true
  }
}

export async function saveRememberedCredential(email: string, password: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase()
  try {
    localStorage.setItem(REMEMBER_ME_PREF_KEY, '1')
    localStorage.setItem(REMEMBERED_EMAIL_KEY, cleanEmail)
  } catch {
    // Ignore storage access errors
  }

  const key = await getOrCreateCryptoKey()
  if (!key || typeof crypto === 'undefined' || !crypto.subtle) return
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const encoded = new TextEncoder().encode(JSON.stringify({ email: cleanEmail, password }))
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded)
    const payload: StoredEncryptedPayload = {
      v: 1,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(encrypted)),
    }
    localStorage.setItem(REMEMBERED_CREDENTIAL_KEY, JSON.stringify(payload))
  } catch {
    // Ignore encryption or storage errors
  }
}

export async function loadRememberedCredential(): Promise<RememberedCredential | null> {
  if (!readRememberMePref()) return null
  let raw: string | null = null
  try {
    raw = localStorage.getItem(REMEMBERED_CREDENTIAL_KEY)
  } catch {
    return null
  }
  if (!raw) return null

  const key = await getStoredCryptoKey()
  if (!key || typeof crypto === 'undefined' || !crypto.subtle) return null

  try {
    const parsed = JSON.parse(raw) as Partial<StoredEncryptedPayload>
    if (parsed.v !== 1 || !parsed.iv || !parsed.ct) return null
    const iv = base64ToBytes(parsed.iv)
    const ct = base64ToBytes(parsed.ct)
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ct as BufferSource,
    )
    const data = JSON.parse(new TextDecoder().decode(decrypted)) as Partial<RememberedCredential>
    if (typeof data.email === 'string' && typeof data.password === 'string' && data.password.length > 0) {
      return { email: data.email.trim().toLowerCase(), password: data.password }
    }
    return null
  } catch {
    // Corrupted or key-rotated entry: remove silently
    try {
      localStorage.removeItem(REMEMBERED_CREDENTIAL_KEY)
    } catch {
      // Ignore
    }
    return null
  }
}

export async function clearRememberedCredential(rememberMe = false): Promise<void> {
  try {
    localStorage.setItem(REMEMBER_ME_PREF_KEY, rememberMe ? '1' : '0')
    localStorage.removeItem(REMEMBERED_EMAIL_KEY)
    localStorage.removeItem(REMEMBERED_CREDENTIAL_KEY)
  } catch {
    // Ignore storage access errors
  }
  await deleteStoredCryptoKey()
}
