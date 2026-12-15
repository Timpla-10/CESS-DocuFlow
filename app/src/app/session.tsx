import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, getDb, useActiveUser } from '../data/store'
import type { User } from '../data/types'
import { getAuthToken, hasRememberedAuthToken, pinTabAuthToken } from '../lib/authApi'

/** Idle timeout for sessions without Remember me. */
export const IDLE_LIMIT_MS = 30 * 60 * 1000
/** Maximum lifetime for remembered sessions, matching the backend's seven-day expiry. */
export const REMEMBERED_SESSION_LIMIT_MS = 7 * 24 * 60 * 60 * 1000
const KEY = 'docuflow.session'

interface PersistedSession {
  userId: string
  lastActive: number
  rememberMe?: boolean
  signedInAt?: number
}

interface SessionValue {
  user: User | null
  signIn: (user: User, rememberMe: boolean) => void
  signOut: () => void
}

const SessionContext = createContext<SessionValue | null>(null)

function readSession(): PersistedSession | null {
  try {
    const raw = sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeSession(session: PersistedSession, rememberMe: boolean) {
  const serialized = JSON.stringify(session)
  try {
    sessionStorage.setItem(KEY, serialized)
    if (rememberMe) {
      localStorage.setItem(KEY, serialized)
    }
  } catch {
    // Ignore storage access errors
  }
}

function clearSessionForUser(userId: string | null) {
  try {
    sessionStorage.removeItem(KEY)
    const rawShared = localStorage.getItem(KEY)
    if (rawShared) {
      const parsed = JSON.parse(rawShared) as Partial<PersistedSession>
      if (!userId || !parsed.userId || parsed.userId === userId) {
        localStorage.removeItem(KEY)
      }
    }
  } catch {
    try {
      localStorage.removeItem(KEY)
    } catch {
      // Ignore
    }
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const [userId, setUserId] = useState<string | null>(() => {
    const s = readSession()
    const token = getAuthToken()
    if (!s || !token) return null
    const now = Date.now()
    const sessionAge = now - (s.signedInAt ?? s.lastActive)
    const idleTime = now - s.lastActive
    const rememberMe = s.rememberMe ?? hasRememberedAuthToken()
    const expired = rememberMe
      ? sessionAge > REMEMBERED_SESSION_LIMIT_MS || idleTime > REMEMBERED_SESSION_LIMIT_MS
      : idleTime > IDLE_LIMIT_MS
    if (expired) {
      clearSessionForUser(s.userId)
      return null
    }
    const valid = getDb().users.some((u) => u.id === s.userId && u.active)
    if (!valid) return null
    // Pin restored session & token into this tab's sessionStorage so another tab logging into
    // a different account can never overwrite this tab's identity or API Bearer token.
    pinTabAuthToken(token)
    writeSession(s, false)
    return s.userId
  })
  const lastActive = useRef(Date.now())
  const user = useActiveUser(userId)

  const signIn = useCallback((u: User, rememberMe: boolean) => {
    lastActive.current = Date.now()
    writeSession(
      {
        userId: u.id,
        lastActive: lastActive.current,
        rememberMe,
        signedInAt: lastActive.current,
      },
      rememberMe,
    )
    setUserId(u.id)
  }, [])

  const signOut = useCallback(() => {
    void api.signOut()
    clearSessionForUser(userId)
    try {
      sessionStorage.clear()
    } catch {
      /* ignore */
    }
    setUserId(null)
  }, [userId])

  // Track activity and expire idle sessions.
  useEffect(() => {
    if (!userId) return
    const touch = () => {
      lastActive.current = Date.now()
    }
    const events = ['mousedown', 'keydown', 'touchstart', 'scroll'] as const
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    const timer = window.setInterval(() => {
      const idle = Date.now() - lastActive.current
      const session = readSession()
      const rememberMe = session?.userId === userId
        ? session.rememberMe ?? hasRememberedAuthToken()
        : false
      const signedInAt = session?.userId === userId ? session.signedInAt ?? lastActive.current : lastActive.current
      const limit = rememberMe ? REMEMBERED_SESSION_LIMIT_MS : IDLE_LIMIT_MS
      const rememberedLifetimeExpired = rememberMe && Date.now() - signedInAt > REMEMBERED_SESSION_LIMIT_MS
      if (idle > limit || rememberedLifetimeExpired) {
        void api.signOut()
        clearSessionForUser(userId)
        setUserId(null)
        navigate('/session-expired', { replace: true })
      } else {
        writeSession(
          {
            userId,
            lastActive: lastActive.current,
            rememberMe,
            signedInAt,
          },
          false,
        )
      }
    }, 15_000)
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch))
      window.clearInterval(timer)
    }
  }, [userId, navigate])

  const value = useMemo(() => ({ user, signIn, signOut }), [user, signIn, signOut])
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}

/** For pages behind sign-in: the user is guaranteed to exist. */
export function useUser(): User {
  const { user } = useSession()
  if (!user) throw new Error('useUser called without a signed-in user')
  return user
}
