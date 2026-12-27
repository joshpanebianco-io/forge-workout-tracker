import * as React from "react"
import { Sparkles } from "lucide-react"
import { useRegisterSW } from "virtual:pwa-register/react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { APP_VERSION } from "@/lib/version"

type Result = "available" | "updating" | "updated" | "up-to-date" | null

// The version an update was started from. The reload wipes everything else, so
// this is how the new version knows to say that it worked.
const UPDATING_FROM_KEY = "forge.updating-from"
const RELOAD_FALLBACK_MS = 10_000

function justUpdated() {
  const from = window.localStorage.getItem(UPDATING_FROM_KEY)
  return from !== null && from !== APP_VERSION
}

type SwUpdateValue = {
  result: Result
  checking: boolean
  triggerCheck: () => Promise<void>
}

const SwUpdateCtx = React.createContext<SwUpdateValue | null>(null)

export function useSwUpdate() {
  const ctx = React.useContext(SwUpdateCtx)
  if (!ctx) throw new Error("useSwUpdate must be used inside <SwUpdateProvider>")
  return ctx
}

// Minimum gap between automatic SW update checks. Prevents glancing at the
// app dozens of times during a workout from firing dozens of network requests.
const AUTO_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000

export function SwUpdateProvider({ children }: { children: React.ReactNode }) {
  const [result, setResult] = React.useState<Result>(() => (justUpdated() ? "updated" : null))
  const [checking, setChecking] = React.useState(false)
  const regRef = React.useRef<ServiceWorkerRegistration | null>(null)
  const lastAutoCheckRef = React.useRef(0)

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, reg) {
      if (reg) regRef.current = reg
    },
  })

  React.useEffect(() => {
    window.localStorage.removeItem(UPDATING_FROM_KEY)
  }, [])

  // A check finishing late mustn't bring back the question already answered.
  const offerUpdate = React.useCallback(() => {
    setResult((r) => (r === "updating" ? r : "available"))
  }, [])

  React.useEffect(() => {
    if (needRefresh) offerUpdate()
  }, [needRefresh, offerUpdate])

  const runCheck = React.useCallback(async (manual: boolean) => {
    if (!manual) {
      const since = Date.now() - lastAutoCheckRef.current
      if (since < AUTO_CHECK_MIN_INTERVAL_MS) return
      lastAutoCheckRef.current = Date.now()
    }
    if (manual) setChecking(true)
    try {
      const reg =
        regRef.current ?? (await navigator.serviceWorker?.getRegistration()) ?? null
      if (!reg) {
        if (manual) setResult("up-to-date")
        return
      }
      // Kick off the update check. If a new worker is available, the
      // browser starts installing it; if one's already installing from a
      // prior check, this is a no-op.
      await reg.update()
      // Fast path: a previous check already produced a waiting worker.
      if (reg.waiting) {
        offerUpdate()
        return
      }
      // If a worker is currently installing, wait for it to actually
      // finish before deciding. Polling for a few seconds (the old
      // approach) wasn't long enough for real installs — we'd declare
      // "up to date" prematurely, then vite-plugin-pwa's needRefresh
      // would fire a moment later and pop the "available" dialog
      // immediately after. Listening for statechange resolves the moment
      // the new worker hits "installed" (== now waiting).
      if (reg.installing) {
        const sw = reg.installing
        const deadlineMs = manual ? 12000 : 30000
        await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | null = null
          const cleanup = () => {
            sw.removeEventListener("statechange", onChange)
            if (timer) clearTimeout(timer)
          }
          const onChange = () => {
            if (
              sw.state === "installed" ||
              sw.state === "activated" ||
              sw.state === "redundant"
            ) {
              cleanup()
              resolve()
            }
          }
          sw.addEventListener("statechange", onChange)
          timer = setTimeout(() => { cleanup(); resolve() }, deadlineMs)
        })
      }
      if (reg.waiting) {
        offerUpdate()
      } else if (manual) {
        setResult("up-to-date")
      }
    } catch {
      if (manual) setResult("up-to-date")
    } finally {
      if (manual) setChecking(false)
    }
  }, [offerUpdate])

  React.useEffect(() => {
    if (!("serviceWorker" in navigator)) return
    let cancelled = false

    const initial = async () => {
      try {
        await navigator.serviceWorker.ready
      } catch {
        return
      }
      if (cancelled) return
      await runCheck(false)
    }
    initial()

    const onVis = () => {
      if (document.visibilityState === "visible") runCheck(false)
    }
    document.addEventListener("visibilitychange", onVis)
    window.addEventListener("focus", onVis)

    // Periodic check while the app is foregrounded. Without this, a build
    // deployed mid-session never surfaces until the user backgrounds the
    // app or manually clicks "Check for updates" — runCheck's own
    // 5-minute debounce makes this safe to fire on every interval tick.
    const intervalId = setInterval(() => {
      if (!document.hidden) runCheck(false)
    }, AUTO_CHECK_MIN_INTERVAL_MS)

    return () => {
      cancelled = true
      clearInterval(intervalId)
      document.removeEventListener("visibilitychange", onVis)
      window.removeEventListener("focus", onVis)
    }
  }, [runCheck])

  const triggerCheck = React.useCallback(() => runCheck(true), [runCheck])

  const apply = () => {
    setResult("updating")
    window.localStorage.setItem(UPDATING_FROM_KEY, APP_VERSION)
    updateServiceWorker(true)
    // The plugin doesn't reload a page that was opened before any worker was
    // in charge of it, which would leave "Updating" up for good.
    setTimeout(() => window.location.reload(), RELOAD_FALLBACK_MS)
  }

  const dismiss = () => {
    setResult(null)
    setNeedRefresh(false)
  }

  return (
    <SwUpdateCtx.Provider value={{ result, checking, triggerCheck }}>
      {children}
      <ConfirmDialog
        open={result === "available" || result === "updating"}
        onOpenChange={(o) => { if (!o) dismiss() }}
        title={result === "updating" ? "Updating Forge" : "Update available"}
        description={result === "updating"
          ? "This only takes a moment."
          : "A new version of Forge is ready. Reload to install it."}
        confirmLabel="Reload now"
        cancelLabel="Later"
        tone="default"
        busy={result === "updating"}
        hideCancel={result === "updating"}
        icon={<Sparkles className="h-6 w-6" />}
        onConfirm={apply}
      />
      <ConfirmDialog
        open={result === "updated"}
        onOpenChange={(o) => { if (!o) dismiss() }}
        title="Forge is updated"
        description={`You're now on version ${APP_VERSION}.`}
        confirmLabel="OK"
        tone="info"
        hideCancel
        onConfirm={dismiss}
      />
      <ConfirmDialog
        open={result === "up-to-date"}
        onOpenChange={(o) => { if (!o) dismiss() }}
        title="You're up to date"
        description="Forge is already running the latest version."
        confirmLabel="OK"
        tone="info"
        hideCancel
        onConfirm={dismiss}
      />
    </SwUpdateCtx.Provider>
  )
}
