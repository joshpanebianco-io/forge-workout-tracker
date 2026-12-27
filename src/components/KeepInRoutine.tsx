import * as React from "react"
import { Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { updateRoutine } from "@/lib/api"
import { fmtSets, withExerciseKept, type WorkoutSummary } from "@/lib/lifts"
import type { Routine } from "@/lib/types"
import { errorMessage } from "@/lib/utils"

// Offers to save exercises that were added during the workout to its routine.
export function KeepInRoutine({ routine, summary, saved, onFailed }: {
  routine: Routine
  summary: WorkoutSummary
  // Finishing updates the routine too, so this waits for it to be done.
  saved: boolean
  onFailed: () => void
}) {
  const inRoutine = (id: string) => routine.exercises.some((e) => e.exerciseId === id)
  // Decided once, so an exercise stays listed after it's been added.
  const [extras] = React.useState(() => summary.exercises.filter((e) => !inRoutine(e.exerciseId)))
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  if (extras.length === 0) return null

  const toggle = async (extra: (typeof extras)[number]) => {
    setSaving(true)
    setError(null)
    try {
      await updateRoutine(routine.id, {
        ...routine,
        exercises: inRoutine(extra.exerciseId)
          ? routine.exercises.filter((e) => e.exerciseId !== extra.exerciseId)
          : withExerciseKept(routine.exercises, extra, summary.order),
      })
    } catch (e) {
      setError(errorMessage(e, `Couldn't change ${routine.name}. Please try again.`))
      onFailed()
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-muted-foreground">
        Keep {extras.length === 1 ? "this" : "these"} in {routine.name}?
      </h2>
      <Card className="divide-y divide-border/60 px-4">
        {extras.map((e) => {
          const kept = inRoutine(e.exerciseId)
          return (
            <div key={e.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-semibold leading-snug">{e.name}</p>
                <p className="num mt-0.5 text-xs text-muted-foreground">{fmtSets(e.sets, e.targetReps)}</p>
              </div>
              <Button
                variant={kept ? "secondary" : "default"}
                className="shrink-0 px-4"
                aria-pressed={kept}
                aria-label={`Keep ${e.name} in ${routine.name}`}
                disabled={!saved || saving}
                onClick={() => toggle(e)}
              >
                {kept ? <><Check className="h-4 w-4 text-success" strokeWidth={3} /> Added</> : "Add"}
              </Button>
            </div>
          )
        })}
      </Card>
      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      )}
    </section>
  )
}
