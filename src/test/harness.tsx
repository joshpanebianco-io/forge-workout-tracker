import * as React from "react"
import { render } from "@testing-library/react"
import { vi } from "vitest"
import { FakePostgrest, type Tables } from "./fake-postgrest"
import { fakeSession, seedTables } from "./fixtures"

export function installBackend(tables: Tables = seedTables()) {
  const backend = new FakePostgrest(tables)
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (navigator.onLine === false) throw new TypeError("Failed to fetch")
    const res = await backend.handle({
      method: init?.method ?? "GET",
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: init?.body as string | undefined,
    })
    return new Response(res.body, { status: res.status, headers: res.headers })
  })
  return backend
}

// `silent` changes connectivity without telling running code, for when it
// changed while the app was closed.
export function setOnline(online: boolean, { silent = false } = {}) {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online })
  if (!silent) window.dispatchEvent(new Event(online ? "online" : "offline"))
}

// A device that has never opened the app: no IndexedDB cache, signed in.
export async function freshDevice() {
  setOnline(true)
  localStorage.clear()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("forge", 1)
    req.onupgradeneeded = () => { req.result.createObjectStore("kv") }
    req.onsuccess = () => {
      const tx = req.result.transaction("kv", "readwrite")
      tx.objectStore("kv").clear()
      tx.oncomplete = () => { req.result.close(); resolve() }
    }
    req.onerror = () => reject(req.error)
  })
  localStorage.setItem("sb-fake-auth-token", JSON.stringify(fakeSession()))
}

// Fresh module graph per launch, so in-memory caches start empty exactly as
// they do on a cold start while IndexedDB and localStorage carry over.
export async function launch(ui: (m: AppModules) => React.ReactNode) {
  vi.resetModules()
  const m = await loadModules()
  const wrap = (node: React.ReactNode) => (
    <m.ThemeProvider>
      <m.NetworkProvider>
        <m.AuthProvider>
          <m.WorkoutSessionProvider>{node}</m.WorkoutSessionProvider>
        </m.AuthProvider>
      </m.NetworkProvider>
    </m.ThemeProvider>
  )
  return { modules: m, ...render(wrap(ui(m))) }
}

async function loadModules() {
  const [app, workout, auth, theme, network, session, api] = await Promise.all([
    import("@/App"), import("@/screens/Workout"), import("@/lib/auth"), import("@/lib/theme"),
    import("@/lib/network"), import("@/lib/session"), import("@/lib/api"),
  ])
  return {
    App: app.default, Workout: workout.Workout, useAuth: auth.useAuth, api,
    AuthProvider: auth.AuthProvider, ThemeProvider: theme.ThemeProvider,
    NetworkProvider: network.NetworkProvider, WorkoutSessionProvider: session.WorkoutSessionProvider,
  }
}
export type AppModules = Awaited<ReturnType<typeof loadModules>>
