import * as React from "react"
import { Sheet } from "@/components/ui/sheet"
import { Button } from "@/components/ui/button"
import { useExercises } from "@/lib/api"
import { fmtSets } from "@/lib/lifts"
import type { Routine } from "@/lib/types"

// Pulls in the drag-and-drop code, so it only loads when someone edits.
const RoutineSheet = React.lazy(() =>
  import("@/components/RoutineSheet").then((m) => ({ default: m.RoutineSheet }))
)

export function RoutinePreviewSheet({ routine, workoutOpen = false, onStart, onChanged, onClose }: {
  // Undefined once it has been deleted from the editor.
  routine: Routine | undefined
  workoutOpen?: boolean
  onStart: () => void
  onChanged: () => void
  onClose: () => void
}) {
  const { data: exercises, loading } = useExercises()
  const byId = React.useMemo(() => new Map(exercises.map((e) => [e.id, e])), [exercises])
  // The routine as it was when Edit was tapped: a refresh in the background
  // mustn't reset what's being typed.
  const [editing, setEditing] = React.useState<Routine | null>(null)
  const gone = !routine && !editing

  React.useEffect(() => {
    if (gone) onClose()
  }, [gone, onClose])

  if (editing) {
    return (
      <React.Suspense fallback={null}>
        <RoutineSheet
          open
          routine={editing}
          onOpenChange={(open) => { if (!open) setEditing(null) }}
          onSaved={onChanged}
        />
      </React.Suspense>
    )
  }
  if (!routine) return null
  const empty = routine.exercises.length === 0

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose() }} title={routine.name}>
      <p className="mb-3 text-sm text-muted-foreground">
        {empty ? "No exercises yet. Tap Edit to add some." : "Starts with, in this order"}
      </p>
      <ol className="flex flex-col gap-2">
        {routine.exercises.map((e, i) => {
          const exercise = byId.get(e.exerciseId)
          return (
            <li key={i} className="flex items-center gap-2 rounded-2xl bg-card p-3 ring-inset-border">
              <span className="num w-7 shrink-0 text-center text-sm font-bold text-primary">{i + 1}</span>
              <div className="min-w-0 flex-1">
                {exercise || !loading ? (
                  <>
                    <p className="line-clamp-2 text-sm font-semibold leading-snug">{exercise?.name ?? "Unknown exercise"}</p>
                    <p className="text-xs text-muted-foreground">{exercise?.muscle}</p>
                  </>
                ) : (
                  <div className="h-9 w-2/3 animate-pulse rounded-lg bg-secondary" />
                )}
              </div>
              <span className="num shrink-0 text-sm font-bold">{fmtSets(e.sets, e.targetReps)}</span>
            </li>
          )
        })}
      </ol>
      <div className="sticky bottom-0 -mx-5 -mb-5 mt-3 bg-card px-5 pb-5 pt-4">
        {workoutOpen && (
          <p className="mb-2 text-center text-xs text-muted-foreground">Finish your open workout first.</p>
        )}
        <div className="flex gap-2">
          <Button size="lg" variant="secondary" onClick={() => setEditing(routine)}>Edit</Button>
          <Button size="lg" className="flex-1" disabled={workoutOpen} onClick={onStart}>Start workout</Button>
        </div>
      </div>
    </Sheet>
  )
}
