import { createClient, type Session } from "@supabase/supabase-js"
import type { Database } from "./database.types"

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !key) {
  throw new Error(
    "Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY — check .env.local"
  )
}

// supabase-js's own default, spelled out because savedSession reads it.
const SESSION_KEY = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`

// Who is signed in on this device, without waiting for anything. Asking
// supabase.auth.getSession() renews an expired sign-in first, which without
// signal takes about 25 seconds and then reports that nobody is signed in.
// Supabase deletes this entry once a sign-in is really over.
export function savedSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as Session | null
    return session?.refresh_token && session.user?.id ? session : null
  } catch {
    return null
  }
}

export const savedUserId = () => savedSession()?.user.id ?? null

const WRITE_TIMEOUT_MS = 20_000
const TRY_AGAIN = [401, 408, 425, 429]

// Turns every reply that says nothing about the change itself (server trouble,
// an expired sign-in, no answer) into a connection failure, so that what's left
// is a real refusal. The mutation queue keeps the first kind and gives up on
// the second.
const databaseFetch: typeof fetch = async (input, init) => {
  if (!String(input instanceof Request ? input.url : input).includes("/rest/v1/")) return fetch(input, init)
  // If the sign-in can't be renewed, supabase-js carries on signed out. Reads
  // then come back empty and updates report success having changed nothing.
  if (new Headers(init?.headers).get("Authorization") === `Bearer ${key}` && savedSession()) {
    throw new TypeError("Failed to fetch: sign-in not renewed yet")
  }
  if (!init?.method || init.method === "GET" || init.method === "HEAD") return fetch(input, init)

  const giveUp = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const noAnswer = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TypeError("Failed to fetch: no answer"))
      giveUp.abort()
    }, WRITE_TIMEOUT_MS)
  })
  try {
    const res = await Promise.race([fetch(input, { ...init, signal: giveUp.signal }), noAnswer])
    if (res.status >= 500 || TRY_AGAIN.includes(res.status)) {
      throw new TypeError(`Failed to fetch: server answered ${res.status}`)
    }
    return res
  } finally {
    clearTimeout(timer)
  }
}

export const supabase = createClient<Database>(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: SESSION_KEY,
  },
  global: { fetch: databaseFetch },
})
