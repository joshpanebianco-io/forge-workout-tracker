import * as React from "react"
import { render } from "@testing-library/react"
import { vi } from "vitest"
import { FakePostgrest, type Tables } from "./fake-postgrest"
import { fakeSession, seedTables } from "./fixtures"

export function installBackend(tables: Tables = seedTables()) {
  const backend = new FakePostgrest(tables)
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (navigator.onLine === false) throw new TypeError("Failed to fetch")
    if (new Headers(init?.headers).get("apikey") !== runningKey) return new Promise(() => {})
    if (String(input).includes("/auth/v1/token")) return Response.json(fakeSession())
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

// Closing the app stops everything it had running. Here it would otherwise carry
// on in the background, sending the very changes the next launch is meant to.
let launches = 0
let runningKey = ""
let clearRunning = () => {}
export async function closeApp() {
  runningKey = ""
  // Lets anything half-way through reach the network, which no longer answers.
  await new Promise((r) => setTimeout(r, 30))
  clearRunning()
}
function trackRunning() {
  const undo: (() => void)[] = []
  const { setTimeout: later, setInterval: every, BroadcastChannel: Channel } = globalThis
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const timer = later(fn, ms)
    // Shorter ones are the fake IndexedDB finishing its transactions.
    if (ms >= 500) undo.push(() => clearTimeout(timer))
    return timer
  }) as typeof later
  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    const timer = every(fn, ms)
    undo.push(() => clearInterval(timer))
    return timer
  }) as typeof every
  // supabase-js uses one to tell other open tabs about sign-ins.
  globalThis.BroadcastChannel = class extends Channel {
    constructor(name: string) {
      super(name)
      undo.push(() => this.close())
    }
  }
  undo.push(() => {
    Object.assign(globalThis, { setTimeout: later, setInterval: every, BroadcastChannel: Channel })
  })
  for (const target of [window, document]) {
    const listen = target.addEventListener
    target.addEventListener = (type: string, fn: EventListener, options?: AddEventListenerOptions) => {
      if (["online", "offline", "visibilitychange"].includes(type)) {
        undo.push(() => target.removeEventListener(type, fn, options))
      }
      listen.call(target, type, fn, options)
    }
    undo.push(() => { target.addEventListener = listen })
  }
  clearRunning = () => { undo.forEach((u) => u()); clearRunning = () => {} }
}

// A device that has never opened the app: no IndexedDB cache, signed in.
export async function freshDevice() {
  await closeApp()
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
async function startFresh() {
  await closeApp()
  trackRunning()
  runningKey = `test-key-${++launches}`
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", runningKey)
  vi.resetModules()
}

// Just the part that saves changes, without any screens.
export async function launchQueue() {
  await startFresh()
  return import("@/lib/mutation-queue")
}

export async function launch(ui: (m: AppModules) => React.ReactNode) {
  await startFresh()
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
