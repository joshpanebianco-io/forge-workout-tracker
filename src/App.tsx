import { lazy, Suspense, useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { AppShell } from "@/components/AppShell"
import { RotatePrompt } from "@/components/RotatePrompt"
import { RefusedChanges } from "@/components/RefusedChanges"
import { SessionAutoClose } from "@/components/SessionAutoClose"
import type { NavigateOptions, Tab } from "@/components/BottomNav"
import { Home } from "@/screens/Home"
import { Workout } from "@/screens/Workout"
import { useAuth } from "@/lib/auth"
import { ensureExercisesCached } from "@/lib/api"
import { useToday } from "@/lib/today"
import { SwUpdateProvider } from "@/lib/sw-update"

// Code-split everything except the two screens you land on first
// (Home / Workout). Each chunk only loads when its tab is opened.
const Stats = lazy(() =>
  import("@/screens/Stats").then((m) => ({ default: m.Stats }))
)
const History = lazy(() =>
  import("@/screens/History").then((m) => ({ default: m.History }))
)
const Profile = lazy(() =>
  import("@/screens/Profile").then((m) => ({ default: m.Profile }))
)
const Login = lazy(() =>
  import("@/screens/Login").then((m) => ({ default: m.Login }))
)

function ScreenFallback() {
  return (
    <div className="flex flex-1 items-center justify-center py-20">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>("home")
  const [statsInitTab, setStatsInitTab] = useState<string | null>(null)
  const [routineToStart, setRoutineToStart] = useState<string | null>(null)
  const [workoutReloads, setWorkoutReloads] = useState(0)
  const { session, loading } = useAuth()
  const today = useToday().getTime()
  const userId = session?.user.id

  useEffect(() => {
    if (userId) ensureExercisesCached(userId).catch(() => { /* retried next launch */ })
  }, [userId])

  const navigate = (next: Tab, opts?: NavigateOptions) => {
    setTab(next)
    setStatsInitTab(next === "stats" ? (opts?.statsTab ?? null) : null)
    setRoutineToStart(next === "workout" ? (opts?.startRoutineId ?? null) : null)
  }

  // An open workout keeps its own copy of the sets, so it has to start again to
  // stop showing a change that was refused.
  const reloadWorkout = () => {
    setRoutineToStart(null)
    setWorkoutReloads((n) => n + 1)
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  return (
    <SwUpdateProvider>
      <RotatePrompt />
      {!session ? (
        <Suspense fallback={<ScreenFallback />}>
          <Login />
        </Suspense>
      ) : (
        <AppShell active={tab} onChange={(t) => navigate(t)}>
          <SessionAutoClose />
          <RefusedChanges onDismiss={reloadWorkout} />
          {tab === "home" && <Home onNavigate={navigate} />}
          {tab === "workout" && <Workout key={workoutReloads} startRoutineId={routineToStart} onNavigate={navigate} />}
          {tab === "history" && (
            <Suspense fallback={<ScreenFallback />}>
              <History key={today} />
            </Suspense>
          )}
          {tab === "stats" && (
            <Suspense fallback={<ScreenFallback />}>
              <Stats key={`${statsInitTab ?? "_"}:${today}`} initialTab={statsInitTab ?? "overview"} />
            </Suspense>
          )}
          {tab === "profile" && (
            <Suspense fallback={<ScreenFallback />}>
              <Profile />
            </Suspense>
          )}
        </AppShell>
      )}
    </SwUpdateProvider>
  )
}
