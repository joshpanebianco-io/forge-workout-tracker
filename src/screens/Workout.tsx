import * as React from "react"
import {
  Check, Plus, Timer, Trophy, Flame, X, ChevronDown, ChevronUp, Loader2, MoreVertical, Trash2,
  Pencil,
} from "lucide-react"
import { ScreenHeader } from "@/components/ScreenHeader"
import { Card } from "@/components/ui/card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import {
  useActiveWorkout, useRoutines, toggleSetDone, addSet, finishWorkout,
  startWorkoutFromRoutine, startEmptyWorkout, addExerciseToWorkout,
  removeExerciseFromWorkout, discardWorkout, deleteSet,
} from "@/lib/api"
import { useAuth } from "@/lib/auth"
import { ExercisePickerSheet } from "@/components/ExercisePickerSheet"
import { SetEditorSheet, type SetPatch } from "@/components/SetEditorSheet"
import { WorkoutTitleEditSheet } from "@/components/WorkoutTitleEditSheet"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import type { Exercise, ExerciseLog, SetEntry, Workout as WorkoutType } from "@/lib/types"
import { cn, fmtElapsed } from "@/lib/utils"
import { useWorkoutSession, useTick, RestDefaults } from "@/lib/session"
import { CLOSE_WARNING_MIN, sessionDeadline } from "@/lib/session-limit"

function DurationDisplay({ startedAt }: { startedAt: number }) {
  const now = useTick(1000)
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000))
  return <>{fmtElapsed(elapsed)}</>
}

function AutoCloseHint({ startedAt }: { startedAt: string }) {
  const now = useTick(15_000)
  const minutesLeft = Math.ceil((sessionDeadline(startedAt) - now) / 60_000)
  if (minutesLeft > CLOSE_WARNING_MIN) return null
  return (
    <p role="status" className="px-4 pb-3 text-center text-xs text-muted-foreground">
      Auto-saves at 2 hours · <span className="num font-semibold text-foreground">{Math.max(1, minutesLeft)} min</span> left
    </p>
  )
}

function RestTimerCard({ endsAt, onClear }: { endsAt: number; onClear: () => void }) {
  const now = useTick(1000)
  const remaining = Math.max(0, Math.ceil((endsAt - now) / 1000))
  return (
    <div className="sticky top-0 z-30 bg-background px-5 py-2">
      <Card className="tint-blue flex items-center gap-3 p-4 shadow-soft">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/15">
          <Timer className="h-5 w-5" />
        </div>
        <div className="flex-1">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-80">
            {remaining === 0 ? "Rest complete" : "Resting"}
          </p>
          <p className="num text-xl font-bold">
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
          </p>
        </div>
        <button
          onClick={onClear}
          aria-label="Skip rest"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-card/60 hover:bg-card"
        >
          <X className="h-4 w-4" />
        </button>
      </Card>
    </div>
  )
}

export function Workout() {
  const { user } = useAuth()
  const { data: active, loading, refetch, setData: setActive } = useActiveWorkout()
  const { data: routines } = useRoutines()
  const [starting, setStarting] = React.useState<string | null>(null)
  const [creatingEmpty, setCreatingEmpty] = React.useState(false)
  const [startError, setStartError] = React.useState<string | null>(null)

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!active) {
    return (
      <div className="flex flex-col gap-4 pb-4">
        <ScreenHeader title="Workout" subtitle="Start a session" />
        <div className="flex flex-col gap-3 px-5">
          {startError && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {startError}
            </p>
          )}
          {routines.length > 0 && (
            <>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Pick a routine
              </p>
              <div className="flex flex-col gap-2.5">
                {routines.map((r) => (
                  <Card key={r.id} className="overflow-hidden p-0">
                    <button
                      onClick={async () => {
                        if (!user) return
                        setStarting(r.id)
                        setStartError(null)
                        try {
                          await startWorkoutFromRoutine(r.id, user.id)
                          refetch()
                        } catch (e) {
                          setStartError(startErrorMessage(e))
                        } finally {
                          setStarting(null)
                        }
                      }}
                      disabled={starting !== null}
                      className="flex w-full items-center gap-3 p-4 text-left hover:bg-secondary/40 disabled:opacity-60"
                    >
                      <div className={`h-12 w-1.5 rounded-full bg-gradient-to-b ${r.color}`} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{r.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.exercises.length} exercises {r.schedule && `· ${r.schedule}`}
                        </p>
                      </div>
                      {starting === r.id ? (
                        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                      ) : (
                        <span className={buttonVariants({ size: "sm" })}>Start</span>
                      )}
                    </button>
                  </Card>
                ))}
              </div>
              <div className="my-2 flex items-center gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
            </>
          )}
          <Button
            variant="secondary"
            size="lg"
            disabled={creatingEmpty}
            onClick={async () => {
              if (!user) return
              setCreatingEmpty(true)
              setStartError(null)
              try {
                await startEmptyWorkout(user.id)
                refetch()
              } catch (e) {
                setStartError(startErrorMessage(e))
              } finally {
                setCreatingEmpty(false)
              }
            }}
          >
            {creatingEmpty ? <Loader2 className="h-4 w-4 animate-spin" /> : (
              <><Plus className="h-4 w-4" /> Empty workout</>
            )}
          </Button>
          {routines.length === 0 && (
            <p className="text-center text-xs text-muted-foreground">
              Create a routine from the Home tab to make starting sessions easier.
            </p>
          )}
        </div>
      </div>
    )
  }

  return <ActiveSession workout={active} onFinished={() => setActive(null)} />
}

function startErrorMessage(e: unknown) {
  return e instanceof Error ? e.message : "Couldn't start the workout. Please try again."
}

function ActiveSession({
  workout, onFinished,
}: {
  workout: WorkoutType
  // Called after the workout transitions to a terminal state (finish or
  // discard). Parent uses this to clear the active workout locally instead
  // of refetching from the server.
  onFinished: () => void
}) {
  // Local state is the source of truth for the active session. Mutations
  // update this optimistically and the server only confirms. We never
  // refetch the workout mid-session — the next mount (after a tab switch
  // or reload) picks up the canonical server copy.
  const [logs, setLogs] = React.useState<ExerciseLog[]>(workout.exercises)
  const [title, setTitle] = React.useState(workout.title)
  const [finishing, setFinishing] = React.useState(false)
  const [confirmFinish, setConfirmFinish] = React.useState(false)
  const [finishError, setFinishError] = React.useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [pickerAdding, setPickerAdding] = React.useState(false)
  const [editSet, setEditSet] = React.useState<{ set: SetEntry; exerciseName: string } | null>(null)
  const [showFinishMenu, setShowFinishMenu] = React.useState(false)
  const [confirmDiscard, setConfirmDiscard] = React.useState(false)
  const [discardError, setDiscardError] = React.useState<string | null>(null)
  const [confirmRemoveEx, setConfirmRemoveEx] = React.useState<string | null>(null)
  const [removingEx, setRemovingEx] = React.useState(false)
  const [removeExError, setRemoveExError] = React.useState<string | null>(null)
  const [renameOpen, setRenameOpen] = React.useState(false)

  const session = useWorkoutSession()
  // syncWorkout / startRest are referentially stable (useCallback w/ []) but
  // the surrounding `session` value object changes on every provider state
  // tick. Pull the stable fn refs out so effects + memoized callbacks can
  // depend on them directly and don't re-run on every collapse/rest update.
  const { syncWorkout, startRest } = session

  // Re-sync local state only when the workout identity changes (start /
  // resume). Deliberately doesn't depend on workout.exercises — that would
  // let a parent re-render clobber our optimistic state mid-session.
  React.useEffect(() => {
    setLogs(workout.exercises)
    setTitle(workout.title)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workout.id])

  // Names, muscle and equipment are read from the live workout rather than the
  // copy in `logs`, so a correction from the server or a rename shows up
  // mid-session. Sets deliberately aren't: `logs` is their source of truth.
  const exerciseByLog = React.useMemo(
    () => new Map(workout.exercises.map((e) => [e.id, e.exercise])),
    [workout.exercises],
  )

  const logIdsKey = React.useMemo(() => logs.map((l) => l.id).join("|"), [logs])
  React.useEffect(() => {
    syncWorkout(workout.id, logIdsKey ? logIdsKey.split("|") : [])
  }, [workout.id, logIdsKey, syncWorkout])

  const startedAtMs = React.useMemo(() => new Date(workout.date).getTime(), [workout.date])

  const completedSets = logs.reduce((acc, e) => acc + e.sets.filter((s) => s.done).length, 0)
  const totalSets = logs.reduce((acc, e) => acc + e.sets.length, 0)
  const totalReps = logs.reduce(
    (acc, e) => acc + e.sets.filter((s) => s.done).reduce((a, s) => a + s.reps, 0), 0
  )
  const progress = totalSets === 0 ? 0 : Math.round((completedSets / totalSets) * 100)

  // Refs let callbacks remain referentially stable while still seeing the
  // latest state. Stable callbacks are required so React.memo on SetRow can
  // skip re-renders when an unrelated parent state change occurs.
  const logsRef = React.useRef(logs)
  React.useEffect(() => { logsRef.current = logs }, [logs])

  const handleToggle = React.useCallback(async (exId: string, setId: string, exerciseName: string) => {
    const current = logsRef.current.find((e) => e.id === exId)?.sets.find((s) => s.id === setId)
    if (!current) return
    if (current.weight === 0 && current.reps === 0 && !current.done) {
      setEditSet({ set: current, exerciseName })
      return
    }
    const next = !current.done
    setLogs((prev) =>
      prev.map((e) => e.id === exId
        ? { ...e, sets: e.sets.map((s) => s.id === setId ? { ...s, done: next } : s) }
        : e)
    )
    if (next) startRest(current.rest ?? RestDefaults.seconds)
    try { await toggleSetDone(setId, next) }
    catch {
      setLogs((prev) =>
        prev.map((e) => e.id === exId
          ? { ...e, sets: e.sets.map((s) => s.id === setId ? { ...s, done: !next } : s) }
          : e)
      )
    }
  }, [startRest])

  const handleEditSet = React.useCallback((exId: string, setId: string, exerciseName: string) => {
    const set = logsRef.current.find((e) => e.id === exId)?.sets.find((s) => s.id === setId)
    if (set) setEditSet({ set, exerciseName })
  }, [])

  const handleDeleteSet = React.useCallback(async (exId: string, setId: string) => {
    const prev = logsRef.current
    setLogs((cur) =>
      cur.map((e) => e.id === exId ? { ...e, sets: e.sets.filter((s) => s.id !== setId) } : e)
    )
    try { await deleteSet(setId) }
    catch { setLogs(prev) }
  }, [])

  // Sheet has already awaited the server; apply confirmed values locally.
  const handleSetPatched = React.useCallback((setId: string, patch: SetPatch) => {
    setLogs((cur) =>
      cur.map((e) => ({
        ...e,
        sets: e.sets.map((s) => s.id === setId ? {
          ...s,
          weight: patch.weight,
          reps: patch.reps,
          rest: patch.rest ?? undefined,
        } : s),
      }))
    )
  }, [])

  const handleSetDeletedFromSheet = React.useCallback((setId: string) => {
    setLogs((cur) =>
      cur.map((e) => ({ ...e, sets: e.sets.filter((s) => s.id !== setId) }))
    )
  }, [])

  // Per-exercise in-flight guard: a double-tap can fire two adds before logs
  // (and logsRef) commit, and both would compute the same set_number and
  // collide on UNIQUE(workout_exercise_id, set_number). Drop the second tap.
  const addingSetRef = React.useRef<Set<string>>(new Set())

  const handleAddSet = async (exId: string) => {
    if (addingSetRef.current.has(exId)) return
    const log = logsRef.current.find((e) => e.id === exId)
    const last = log?.sets[log.sets.length - 1]
    // Next set_number = max(existing)+1, NOT the array length. Deleting a
    // non-last set leaves a gap (survivors keep their numbers), so length+1
    // would reuse an occupied number and violate the UNIQUE constraint.
    const setNumber =
      (log?.sets.reduce((m, s) => Math.max(m, s.setNumber ?? 0), 0) ?? 0) + 1
    addingSetRef.current.add(exId)
    try {
      const created = await addSet(
        exId,
        last ? { weight: last.weight, reps: last.reps, rest: last.rest } : null,
        setNumber,
      )
      setLogs((cur) =>
        cur.map((e) => e.id === exId ? { ...e, sets: [...e.sets, created] } : e)
      )
    } catch (e) {
      console.error(e)
    } finally {
      addingSetRef.current.delete(exId)
    }
  }

  const handleFinish = async () => {
    setFinishing(true)
    setFinishError(null)
    try {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
      const durationMin = Math.max(1, Math.round(elapsedSec / 60))
      await finishWorkout(workout.id, durationMin)
      session.clearRest()
      setConfirmFinish(false)
      onFinished()
    } catch (e: any) {
      setFinishError(e?.message ?? "Failed to finish workout")
    } finally {
      setFinishing(false)
    }
  }

  const handleDiscard = () => {
    setShowFinishMenu(false)
    setConfirmDiscard(true)
  }

  const doDiscard = async () => {
    setFinishing(true)
    setDiscardError(null)
    try {
      await discardWorkout(workout.id)
      session.clearRest()
      setConfirmDiscard(false)
      onFinished()
    } catch (e: any) {
      setDiscardError(e?.message ?? "Failed to discard workout")
    } finally {
      setFinishing(false)
    }
  }

  const handleRemoveExercise = (weId: string) => {
    setConfirmRemoveEx(weId)
  }

  const doRemoveExercise = async () => {
    if (!confirmRemoveEx) return
    const idToRemove = confirmRemoveEx
    const snapshot = logsRef.current
    setRemovingEx(true)
    setRemoveExError(null)
    setLogs((cur) => cur.filter((e) => e.id !== idToRemove))
    setConfirmRemoveEx(null)
    try {
      await removeExerciseFromWorkout(idToRemove)
    } catch (e: any) {
      setLogs(snapshot)
      setConfirmRemoveEx(idToRemove)
      setRemoveExError(e?.message ?? "Failed to remove exercise")
    } finally {
      setRemovingEx(false)
    }
  }

  const handlePickExercises = async (picked: Exercise[]) => {
    setPickerAdding(true)
    try {
      // Seed from max(existing position), NOT logs.length. Removing a non-last
      // exercise leaves a gap below the max, so length+1 would collide with the
      // surviving top exercise and trip UNIQUE(workout_id, position). The local
      // counter then increments monotonically across a multi-pick (the awaited
      // setLogs may not have committed before the next iteration, so we can't
      // re-read logsRef mid-loop).
      let position = logsRef.current.reduce((m, l) => Math.max(m, l.position ?? 0), 0)
      for (const ex of picked) {
        position += 1
        const pos = position
        try {
          const { workoutExerciseId, initialSet } = await addExerciseToWorkout(
            workout.id,
            ex.id,
            pos,
          )
          setLogs((cur) => [
            ...cur,
            { id: workoutExerciseId, position: pos, exercise: ex, sets: [initialSet] },
          ])
        } catch (e) {
          console.error(e)
        }
      }
    } finally {
      setPickerAdding(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 pb-4">
      <ScreenHeader
        subtitle="Active session"
        title={title}
        right={
          <div className="relative">
            <button
              onClick={() => setShowFinishMenu((v) => !v)}
              aria-label="Workout options"
              aria-expanded={showFinishMenu}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary ring-inset-border"
            >
              <MoreVertical className="h-4 w-4" />
            </button>
            {showFinishMenu && (
              <>
              <div className="fixed inset-0 z-10" onClick={() => setShowFinishMenu(false)} />
              <div className="absolute right-0 top-12 z-20 w-44 rounded-xl bg-card p-1 text-left text-sm shadow-card ring-inset-border">
                <button
                  onClick={() => { setRenameOpen(true); setShowFinishMenu(false) }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 hover:bg-secondary/60"
                >
                  <Pencil className="h-3.5 w-3.5" /> Rename
                </button>
                <button
                  onClick={handleDiscard}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Discard workout
                </button>
              </div>
              </>
            )}
          </div>
        }
      />

      {/* Session summary */}
      <div className="px-5">
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-3 divide-x divide-border/60">
            <SummaryCell label="Duration" value={<DurationDisplay startedAt={startedAtMs} />} icon={<Timer className="h-3.5 w-3.5" />} />
            <SummaryCell label="Reps" value={`${totalReps}`} icon={<Flame className="h-3.5 w-3.5" />} />
            <SummaryCell label="Sets" value={`${completedSets}/${totalSets}`} icon={<Check className="h-3.5 w-3.5" />} />
          </div>
          <div className="px-4 pb-3">
            <Progress value={progress} />
          </div>
          <AutoCloseHint startedAt={workout.date} />
        </Card>
      </div>

      {/* Rest timer */}
      {session.restEndsAt != null && (
        <RestTimerCard endsAt={session.restEndsAt} onClear={session.clearRest} />
      )}

      {/* Exercises */}
      <div className="flex flex-col gap-3 px-5">
        {logs.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted-foreground">
            No exercises yet. Tap "Add exercise" below.
          </Card>
        ) : logs.map((log, idx) => {
          const isCollapsed = session.collapsed[log.id]
          const exercise = exerciseByLog.get(log.id) ?? log.exercise
          const exCompleted = log.sets.filter((s) => s.done).length
          return (
            <Card key={log.id} className="p-0 overflow-hidden">
              <div className="flex w-full items-center gap-3 p-4">
                <button
                  onClick={() => session.toggleCollapsed(log.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <span className="tint-blue flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold">
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{exercise.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {exercise.muscle} · {exercise.equipment} · {exCompleted}/{log.sets.length}
                    </p>
                  </div>
                  {isCollapsed ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />}
                </button>
                <button
                  onClick={() => handleRemoveExercise(log.id)}
                  aria-label={`Remove ${exercise.name}`}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {!isCollapsed && (
                <div className="px-4 pb-4">
                  <div className="grid grid-cols-[28px_1fr_1fr_1fr_32px_32px] items-center gap-2 px-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <span className="text-center">Set</span>
                    <span className="text-center">Weight</span>
                    <span className="text-center">Reps</span>
                    <span className="text-center">Rest</span>
                    <span />
                    <span />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {log.sets.map((set, i) => (
                      <SetRow
                        key={set.id}
                        index={i + 1}
                        set={set}
                        exId={log.id}
                        exerciseName={exercise.name}
                        onToggle={handleToggle}
                        onEdit={handleEditSet}
                        onDelete={handleDeleteSet}
                      />
                    ))}
                  </div>
                  <button
                    onClick={() => handleAddSet(log.id)}
                    className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border py-2.5 text-xs font-semibold text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add set
                  </button>
                </div>
              )}
            </Card>
          )
        })}
      </div>

      {/* Add exercise */}
      <div className="px-5 pt-2">
        <Button variant="secondary" className="w-full" onClick={() => setPickerOpen(true)}>
          <Plus className="h-4 w-4" /> Add exercise
        </Button>
      </div>

      {/* Finish */}
      <div className="px-5 pt-2">
        <Button size="lg" className="w-full" onClick={() => setConfirmFinish(true)} disabled={finishing}>
          {finishing ? <Loader2 className="h-4 w-4 animate-spin" /> : "Finish workout"}
        </Button>
      </div>

      {/* Conditional render keeps data hooks (esp. useExercises in the
          picker) from firing while these sheets are closed. */}
      {pickerOpen && (
        <ExercisePickerSheet
          open={pickerOpen}
          onOpenChange={(o) => { if (!pickerAdding) setPickerOpen(o) }}
          multi
          excludeIds={logs.map((l) => l.exercise.id)}
          onPick={handlePickExercises}
        />
      )}

      {editSet && (
        <SetEditorSheet
          set={editSet.set}
          exerciseName={editSet.exerciseName}
          onOpenChange={(o) => !o && setEditSet(null)}
          onPatched={handleSetPatched}
          onDeleted={handleSetDeletedFromSheet}
        />
      )}

      {confirmFinish && (
        <ConfirmDialog
          open={confirmFinish}
          onOpenChange={(o) => { setConfirmFinish(o); if (!o) setFinishError(null) }}
          title="Finish workout?"
          description={
            completedSets < totalSets
              ? `${completedSets} of ${totalSets} sets are marked done. Finishing will save and end the session.`
              : "This will save and end your session."
          }
          confirmLabel="Finish"
          tone="info"
          busy={finishing}
          error={finishError}
          onConfirm={handleFinish}
        />
      )}

      {confirmDiscard && (
        <ConfirmDialog
          open={confirmDiscard}
          onOpenChange={(o) => { setConfirmDiscard(o); if (!o) setDiscardError(null) }}
          title="Discard this workout?"
          description="All sets in this session will be lost. This can't be undone."
          confirmLabel="Discard"
          busy={finishing}
          error={discardError}
          onConfirm={doDiscard}
        />
      )}

      {confirmRemoveEx !== null && (
        <ConfirmDialog
          open={confirmRemoveEx !== null}
          onOpenChange={(o) => { if (!o) { setConfirmRemoveEx(null); setRemoveExError(null) } }}
          title="Remove this exercise?"
          description="The exercise and its sets will be removed from this workout."
          confirmLabel="Remove"
          busy={removingEx}
          error={removeExError}
          onConfirm={doRemoveExercise}
        />
      )}

      {renameOpen && (
        <WorkoutTitleEditSheet
          open={renameOpen}
          onOpenChange={setRenameOpen}
          workoutId={workout.id}
          currentTitle={title}
          onSaved={setTitle}
        />
      )}
    </div>
  )
}

type SetRowProps = {
  index: number
  set: SetEntry
  exId: string
  exerciseName: string
  onToggle: (exId: string, setId: string, exerciseName: string) => void
  onEdit: (exId: string, setId: string, exerciseName: string) => void
  onDelete: (exId: string, setId: string) => void
}

const SetRow = React.memo(function SetRow({
  index, set, exId, exerciseName, onToggle, onEdit, onDelete,
}: SetRowProps) {
  const handleEdit = () => onEdit(exId, set.id, exerciseName)
  return (
    <div
      className={cn(
        "grid grid-cols-[28px_1fr_1fr_1fr_32px_32px] items-center gap-2 rounded-lg px-2 py-2 transition-colors",
        set.done && "bg-primary/10"
      )}
    >
      <span className={cn("text-center text-xs font-semibold", set.done ? "text-primary" : "text-muted-foreground")}>{index}</span>
      <button
        onClick={handleEdit}
        className="num flex items-baseline justify-center gap-0.5 rounded-md px-1 py-0.5 text-sm font-semibold hover:bg-secondary/60"
      >
        {set.weight}
        <span className="text-[10px] font-normal text-muted-foreground">kg</span>
      </button>
      <button
        onClick={handleEdit}
        className="num flex items-baseline justify-center gap-0.5 rounded-md px-1 py-0.5 text-sm font-semibold hover:bg-secondary/60"
      >
        {set.reps}
        <span className="text-[10px] font-normal text-muted-foreground">reps</span>
      </button>
      <button
        onClick={handleEdit}
        className="num rounded-md py-0.5 text-center text-xs text-muted-foreground hover:bg-secondary/60"
      >
        {set.rest != null && set.rest > 0 ? fmtRest(set.rest) : "—"}
      </button>
      <button
        onClick={() => onDelete(exId, set.id)}
        className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        aria-label="Delete set"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      <button
        onClick={() => onToggle(exId, set.id, exerciseName)}
        aria-label={set.done ? `Mark set ${index} not done` : `Mark set ${index} done`}
        aria-pressed={set.done}
        className={cn(
          "flex h-8 w-8 items-center justify-center rounded-lg transition-all",
          set.done
            ? "gradient-primary text-white shadow-soft"
            : "bg-secondary text-muted-foreground hover:bg-secondary/70 ring-inset-border"
        )}
      >
        {set.isPR && set.done ? <Trophy className="h-3.5 w-3.5" /> : <Check className="h-4 w-4" strokeWidth={3} />}
      </button>
    </div>
  )
})

function fmtRest(seconds: number) {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s === 0 ? `${m}m` : `${m}:${String(s).padStart(2, "0")}`
}

function SummaryCell({
  label, value, icon,
}: { label: string; value: React.ReactNode; icon: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 px-3 py-3">
      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {icon} {label}
      </div>
      <p className="num text-lg font-bold">{value}</p>
    </div>
  )
}
