import * as React from "react"
import { Timer } from "lucide-react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { useActiveWorkout, autoCloseWorkout, discardWorkout } from "@/lib/api"
import { useWorkoutSession } from "@/lib/session"
import { sessionDeadline } from "@/lib/session-limit"
import type { Workout } from "@/lib/types"
import { plural } from "@/lib/utils"

// Saves a workout left open past the time limit and tells the user it did.
// Mounted once for the whole signed-in app so it works from any tab.
export function SessionAutoClose() {
  const { data: active } = useActiveWorkout()
  const { clearRest } = useWorkoutSession()
  const [closed, setClosed] = React.useState<Workout | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const activeRef = React.useRef(active)
  React.useEffect(() => { activeRef.current = active }, [active])

  const activeId = active?.id
  const startedAt = active?.date
  React.useEffect(() => {
    if (!activeId || !startedAt) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const check = () => {
      clearTimeout(timer)
      const remaining = sessionDeadline(startedAt) - Date.now()
      if (remaining > 0) {
        timer = setTimeout(check, remaining)
        return
      }
      const workout = activeRef.current
      if (workout?.id !== activeId) return
      autoCloseWorkout(workout)
        .then((result) => {
          if (!result) return
          clearRest()
          setClosed(result)
        })
        .catch((e) => console.error("Auto-close failed", e))
    }

    // Phones suspend timers while the app is in the background, so the usual
    // way to cross the limit is by coming back to it.
    const onVisible = () => { if (document.visibilityState === "visible") check() }
    check()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [activeId, startedAt, clearRest])

  if (!closed) return null

  const setsDone = closed.exercises.reduce((n, e) => n + e.sets.filter((s) => s.done).length, 0)
  const dismiss = () => { setClosed(null); setError(null) }

  if (setsDone > 0) {
    return (
      <ConfirmDialog
        open
        onOpenChange={dismiss}
        title="Workout auto-saved"
        description={`"${closed.title}" passed 2 hours, so it was closed and saved to History with ${plural(setsDone, "set")}.`}
        confirmLabel="OK"
        tone="info"
        icon={<Timer className="h-6 w-6" />}
        hideCancel
        onConfirm={dismiss}
      />
    )
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={dismiss}
      title="Workout auto-closed"
      description={`"${closed.title}" passed 2 hours with no sets ticked off. Keep it in History, or delete it?`}
      confirmLabel="Delete"
      cancelLabel="Keep"
      icon={<Timer className="h-6 w-6" />}
      busy={deleting}
      error={error}
      onConfirm={async () => {
        setDeleting(true)
        setError(null)
        try {
          await discardWorkout(closed.id)
          dismiss()
        } catch (e) {
          setError(e instanceof Error ? e.message : "Failed to delete")
        } finally {
          setDeleting(false)
        }
      }}
    />
  )
}
