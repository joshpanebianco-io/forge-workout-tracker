import * as React from "react"
import {
  Check, Plus, Timer, Trophy, Flame, ChevronDown, ChevronUp, Loader2, MoreVertical, Trash2,
  Pencil, ArrowUpDown, ChevronRight,
} from "lucide-react"
import { ScreenHeader } from "@/components/ScreenHeader"
import { Card, CardButton } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import {
  useActiveWorkout, useRoutines, useExerciseHistory, toggleSetDone, addSet, insertSet,
  updateSets, withSet, withoutSet, withSetUpdates, finishWorkout,
  startWorkoutFromRoutine, startEmptyWorkout, addExerciseToWorkout,
  removeExerciseFromWorkout, discardWorkout, deleteSet,
  reorderExercises, updateRoutine, withOrder, withRoutineOrder,
  type SetUpdate, type SetValues,
} from "@/lib/api"
import { useAuth } from "@/lib/auth"
import { ExercisePickerSheet } from "@/components/ExercisePickerSheet"
import { SetEditorSheet } from "@/components/SetEditorSheet"
import { ReorderSheet } from "@/components/ReorderSheet"
import { RoutinePreviewSheet } from "@/components/RoutinePreviewSheet"
import { FinishSummary } from "@/components/FinishSummary"
import { KeepInRoutine } from "@/components/KeepInRoutine"
import { WorkoutTitleEditSheet } from "@/components/WorkoutTitleEditSheet"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import type { NavigateOptions, Tab } from "@/components/BottomNav"
import type { Exercise, ExerciseLog, Routine, SetEntry, Workout as WorkoutType } from "@/lib/types"
import { beats, fmtLift, fmtTarget, summarise, type ExerciseHistory, type WorkoutSummary } from "@/lib/lifts"
import { dismissUndo, offerUndo } from "@/lib/undo"
import { cn, errorMessage, fmtElapsed, plural } from "@/lib/utils"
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

export function Workout({ startRoutineId = null, onNavigate }: {
  // Set when a routine's Start button was tapped on Home.
  startRoutineId?: string | null
  onNavigate?: (t: Tab, opts?: NavigateOptions) => void
}) {
  const { user } = useAuth()
  const userId = user?.id
  const { data: active, loading, refetch, setData: setActive } = useActiveWorkout()
  const { data: routines, refetch: refetchRoutines } = useRoutines()
  const [previewId, setPreviewId] = React.useState<string | null>(null)
  const closePreview = React.useCallback(() => setPreviewId(null), [])
  const [starting, setStarting] = React.useState(startRoutineId)
  const [startError, setStartError] = React.useState<string | null>(null)
  const [finished, setFinished] = React.useState<{
    summary: WorkoutSummary
    routineId?: string
    saved: boolean
  } | null>(null)
  const [finishError, setFinishError] = React.useState<string | null>(null)

  const start = async (id: string, begin: () => Promise<unknown>) => {
    setStarting(id)
    setStartError(null)
    try {
      await begin()
      refetch()
    } catch (e) {
      setStartError(errorMessage(e, "Couldn't start the workout. Please try again."))
    } finally {
      setStarting(null)
    }
  }

  const startedFromHome = React.useRef(false)
  React.useEffect(() => {
    if (!startRoutineId || !userId || startedFromHome.current) return
    startedFromHome.current = true
    start(startRoutineId, () => startWorkoutFromRoutine(startRoutineId, userId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startRoutineId, userId])

  // The session closes the moment finishing begins, so the summary has to be
  // up before the save rather than after it.
  const finish = async (workoutId: string, result: WorkoutSummary) => {
    setFinishError(null)
    setFinished({ summary: result, routineId: active?.routineId, saved: false })
    try {
      await finishWorkout(workoutId, result.minutes)
      setFinished((f) => f && { ...f, saved: true })
      setActive(null)
    } catch (e) {
      setFinishError(errorMessage(e, "Couldn't save your workout."))
      refetch()
    }
  }

  if (finished) {
    const routine = routines.find((r) => r.id === finished.routineId)
    return (
      <FinishSummary
        summary={finished.summary}
        error={finishError}
        onDone={() => {
          setFinished(null)
          if (!finishError) onNavigate?.("home")
        }}
      >
        {routine && !finishError && (
          <KeepInRoutine
            routine={routine}
            summary={finished.summary}
            saved={finished.saved}
            onFailed={refetchRoutines}
          />
        )}
      </FinishSummary>
    )
  }

  if (active) {
    return (
      <ActiveSession
        workout={active}
        routine={routines.find((r) => r.id === active.routineId)}
        onFinish={finish}
        onDiscarded={() => setActive(null)}
      />
    )
  }

  if (loading || (startRoutineId && starting === startRoutineId)) {
    return (
      <div className="flex flex-1 items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const startRoutine = (id: string) => {
    if (userId) start(id, () => startWorkoutFromRoutine(id, userId))
  }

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
                  <Card
                    key={r.id}
                    className={cn("relative flex items-center gap-3 p-4", starting !== null && "opacity-60")}
                  >
                    <div className={`h-12 w-1.5 rounded-full bg-gradient-to-b ${r.color}`} />
                    <div className="min-w-0 flex-1">
                      <CardButton
                        onClick={() => setPreviewId(r.id)}
                        disabled={starting !== null}
                        aria-haspopup="dialog"
                        className="block w-full truncate font-semibold"
                      >
                        {r.name}
                      </CardButton>
                      <p className="text-xs text-muted-foreground">
                        {plural(r.exercises.length, "exercise")} {r.schedule && `· ${r.schedule}`}
                      </p>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    {starting === r.id ? (
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    ) : (
                      <Button
                        size="sm"
                        className="relative z-10 after:absolute after:-inset-1.5 after:content-['']"
                        aria-label={`Start ${r.name}`}
                        disabled={starting !== null}
                        onClick={() => startRoutine(r.id)}
                      >
                        Start
                      </Button>
                    )}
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
            disabled={starting !== null}
            onClick={() => userId && start("empty", () => startEmptyWorkout(userId))}
          >
            {starting === "empty" ? <Loader2 className="h-4 w-4 animate-spin" /> : (
              <><Plus className="h-4 w-4" /> Empty workout</>
            )}
          </Button>
          {routines.length === 0 && (
            <p className="text-center text-xs text-muted-foreground">
              Create a routine from the Home tab to make starting sessions easier.
            </p>
          )}
        </div>

        {previewId && (
          <RoutinePreviewSheet
            routine={routines.find((r) => r.id === previewId)}
            onStart={() => { closePreview(); startRoutine(previewId) }}
            onChanged={refetchRoutines}
            onClose={closePreview}
          />
        )}
      </div>
  )
}

// Later sets that still hold the same numbers as this one. Changing it is
// taken to mean the rest of the exercise too, unless they've been set apart.
function setsToFill(log: ExerciseLog, index: number) {
  const { weight, reps } = log.sets[index]
  return log.sets
    .map((set, i) => ({ set, number: i + 1 }))
    .filter(({ set, number }) => number > index + 1 && !set.done && set.weight === weight && set.reps === reps)
}

function ActiveSession({
  workout, routine, onFinish, onDiscarded,
}: {
  workout: WorkoutType
  routine: Routine | undefined
  onFinish: (workoutId: string, summary: WorkoutSummary) => void
  onDiscarded: () => void
}) {
  // Local state is the source of truth for the active session. Mutations
  // update this optimistically and the server only confirms. We never
  // refetch the workout mid-session — the next mount (after a tab switch
  // or reload) picks up the canonical server copy.
  const [logs, setLogs] = React.useState<ExerciseLog[]>(workout.exercises)
  const [title, setTitle] = React.useState(workout.title)
  const [discarding, setDiscarding] = React.useState(false)
  const [confirmFinish, setConfirmFinish] = React.useState(false)
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [pickerAdding, setPickerAdding] = React.useState(false)
  const [editSet, setEditSet] = React.useState<{ exId: string; setId: string } | null>(null)
  const [showFinishMenu, setShowFinishMenu] = React.useState(false)
  const [confirmDiscard, setConfirmDiscard] = React.useState(false)
  const [discardError, setDiscardError] = React.useState<string | null>(null)
  const [confirmRemoveEx, setConfirmRemoveEx] = React.useState<string | null>(null)
  const [removingEx, setRemovingEx] = React.useState(false)
  const [removeExError, setRemoveExError] = React.useState<string | null>(null)
  const [renameOpen, setRenameOpen] = React.useState(false)
  const [reorderOpen, setReorderOpen] = React.useState(false)

  const session = useWorkoutSession()
  // syncWorkout / startRest are referentially stable (useCallback w/ []) but
  // the surrounding `session` value object changes on every provider state
  // tick. Pull the stable fn refs out so effects + memoized callbacks can
  // depend on them directly and don't re-run on every collapse/rest update.
  const { syncWorkout, startRest, clearRest } = session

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

  const history = useExerciseHistory(workout.id, workout.date, logs.map((l) => l.exercise.id)).data
  const targets = React.useMemo(
    () => new Map(routine?.exercises.map((e) => [e.exerciseId, fmtTarget(e.sets, e.targetReps)])),
    [routine],
  )

  React.useEffect(() => dismissUndo, [])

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

  const handleToggle = React.useCallback(async (exId: string, setId: string) => {
    const log = logsRef.current.find((e) => e.id === exId)
    const current = log?.sets.find((s) => s.id === setId)
    if (!log || !current) return
    const needsWeight = current.weight === 0 && log.exercise.equipment !== "Bodyweight"
    if (!current.done && (needsWeight || current.reps === 0)) {
      setEditSet({ exId, setId })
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

  const handleEditSet = React.useCallback((exId: string, setId: string) => setEditSet({ exId, setId }), [])

  const handleDeleteSet = React.useCallback((exId: string, setId: string) => {
    const log = logsRef.current.find((e) => e.id === exId)
    const index = log?.sets.findIndex((s) => s.id === setId) ?? -1
    if (!log || index < 0) return
    const set = log.sets[index]
    setEditSet(null)
    setLogs((cur) => withoutSet(cur, setId))
    const deletion = deleteSet(setId)
    deletion.catch(() => setLogs((cur) => withSet(cur, exId, set)))

    offerUndo(`Set ${index + 1} deleted`, async () => {
      const siblings = logsRef.current.find((e) => e.id === exId)?.sets
      if (!siblings) return
      // A set added since the delete may have taken its number.
      const restored = siblings.some((s) => s.setNumber === set.setNumber)
        ? { ...set, setNumber: Math.max(...siblings.map((s) => s.setNumber)) + 1 }
        : set
      setLogs((cur) => withSet(cur, exId, restored))
      // Wait for the delete, or it could land second and remove the set again.
      try { await deletion } catch { return }
      try { await insertSet(exId, restored) }
      catch { setLogs((cur) => withoutSet(cur, setId)) }
    })
  }, [])

  const editLog = editSet && logs.find((l) => l.id === editSet.exId)
  const editIndex = editLog ? editLog.sets.findIndex((s) => s.id === editSet.setId) : -1

  const handleSaveSet = async (log: ExerciseLog, index: number, values: SetValues, tick: boolean) => {
    const set = log.sets[index]
    const updates: SetUpdate[] = [{ ids: [set.id], patch: tick ? { ...values, done: true } : values }]
    const fill = setsToFill(log, index)
    if (fill.length > 0) {
      const { rest, ...lift } = values
      const restChanged = rest !== (set.rest ?? null)
      updates.push({ ids: fill.map((f) => f.set.id), patch: restChanged ? values : lift })
    }
    // Starts before the save because iOS only allows sound from within the tap.
    if (tick) startRest(values.rest ?? RestDefaults.seconds)
    try {
      await updateSets(updates)
    } catch (e) {
      if (tick) clearRest()
      throw e
    }
    setLogs((cur) => withSetUpdates(cur, updates))
  }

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

  const handleFinish = () => {
    const minutes = Math.max(1, Math.round((Date.now() - startedAtMs) / 60_000))
    const named = logs.map((l) => ({ ...l, exercise: exerciseByLog.get(l.id) ?? l.exercise }))
    clearRest()
    onFinish(workout.id, summarise(title, minutes, named, history))
  }

  const handleDiscard = () => {
    setShowFinishMenu(false)
    setConfirmDiscard(true)
  }

  const doDiscard = async () => {
    setDiscarding(true)
    setDiscardError(null)
    try {
      await discardWorkout(workout.id)
      clearRest()
      setConfirmDiscard(false)
      onDiscarded()
    } catch (e: any) {
      setDiscardError(e?.message ?? "Failed to discard workout")
    } finally {
      setDiscarding(false)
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
    dismissUndo()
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

  const applyOrder = async (ids: string[]) => {
    const before = logsRef.current
    const ordered = withOrder(before, ids)
    setLogs(ordered)
    try {
      await reorderExercises(workout.id, ordered)
    } catch (e) {
      setLogs(before)
      throw e
    }
  }

  const handleReorder = async (ids: string[], alsoRoutine: boolean) => {
    const before = logsRef.current
    const target = alsoRoutine ? routine : undefined
    await applyOrder(ids)
    if (target) {
      const exerciseIds = ids.flatMap((id) => before.find((l) => l.id === id)?.exercise.id ?? [])
      await updateRoutine(target.id, { ...target, exercises: withRoutineOrder(target.exercises, exerciseIds) })
    }
    offerUndo(target ? `Order saved to ${target.name}` : "Order changed", async () => {
      try {
        await applyOrder(before.map((l) => l.id))
        if (target) await updateRoutine(target.id, target)
      } catch (e) {
        console.error(e)
      }
    })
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
          const { workoutExerciseId, sets } = await addExerciseToWorkout(
            workout.id,
            ex.id,
            pos,
          )
          setLogs((cur) => [
            ...cur,
            { id: workoutExerciseId, position: pos, exercise: ex, sets },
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

      {/* Exercises */}
      <div className="flex flex-col gap-3 px-5">
        {logs.length > 1 && (
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-muted-foreground">{logs.length} exercises</h2>
            <button
              onClick={() => setReorderOpen(true)}
              disabled={pickerAdding}
              className="tint-blue flex h-11 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold disabled:opacity-50"
            >
              <ArrowUpDown className="h-4 w-4" /> Reorder
            </button>
          </div>
        )}
        {logs.length === 0 ? (
          <Card className="p-6 text-center text-sm text-muted-foreground">
            No exercises yet. Tap "Add exercise" below.
          </Card>
        ) : logs.map((log, idx) => {
          const isCollapsed = session.collapsed[log.id]
          const exercise = exerciseByLog.get(log.id) ?? log.exercise
          const exCompleted = log.sets.filter((s) => s.done).length
          const past = history[exercise.id]
          const target = targets.get(exercise.id)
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
                  <div className="mb-3 flex gap-2">
                    {target && <Hint label="Target" value={target} highlight />}
                    <Hint label="Last time" value={fmtLast(past)} />
                  </div>
                  <div className="grid grid-cols-[24px_1fr_1fr_40px_32px_44px] items-center gap-1.5 pb-1.5 pl-2 pr-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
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
                        isPR={set.done && !!past?.best && beats(set, past.best)}
                        exId={log.id}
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
        <Button size="lg" className="w-full" onClick={() => setConfirmFinish(true)}>
          Finish workout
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

      {editLog && editIndex >= 0 && (
        <SetEditorSheet
          key={editSet.setId}
          set={editLog.sets[editIndex]}
          setNumber={editIndex + 1}
          exerciseName={(exerciseByLog.get(editLog.id) ?? editLog.exercise).name}
          alsoFills={setsToFill(editLog, editIndex).map((f) => f.number)}
          onClose={() => setEditSet(null)}
          onSave={(values, tick) => handleSaveSet(editLog, editIndex, values, tick)}
          onDelete={() => handleDeleteSet(editLog.id, editSet.setId)}
        />
      )}

      {reorderOpen && (
        <ReorderSheet
          items={logs.map((l) => ({
            id: l.id,
            name: (exerciseByLog.get(l.id) ?? l.exercise).name,
            done: l.sets.filter((s) => s.done).length,
            total: l.sets.length,
          }))}
          routineName={routine?.name}
          onClose={() => setReorderOpen(false)}
          onSave={handleReorder}
        />
      )}

      {confirmFinish && (
        <ConfirmDialog
          open={confirmFinish}
          onOpenChange={setConfirmFinish}
          title="Finish workout?"
          description={
            completedSets < totalSets
              ? `${completedSets} of ${totalSets} sets are marked done. Finishing will save and end the session.`
              : "This will save and end your session."
          }
          confirmLabel="Finish"
          tone="info"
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
          busy={discarding}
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
  isPR: boolean
  exId: string
  onToggle: (exId: string, setId: string) => void
  onEdit: (exId: string, setId: string) => void
  onDelete: (exId: string, setId: string) => void
}

const SetRow = React.memo(function SetRow({
  index, set, isPR, exId, onToggle, onEdit, onDelete,
}: SetRowProps) {
  const handleEdit = () => onEdit(exId, set.id)
  const value = "num flex h-11 items-baseline justify-center gap-0.5 rounded-md text-[15px] font-semibold leading-[2.75rem] hover:bg-secondary/60"
  return (
    <div
      className={cn(
        "grid grid-cols-[24px_1fr_1fr_40px_32px_44px] items-center gap-1.5 rounded-xl py-1 pl-2 pr-1 transition-colors",
        set.done && "bg-primary/10"
      )}
    >
      <span className={cn("text-center text-xs font-semibold", set.done ? "text-primary" : "text-muted-foreground")}>{index}</span>
      <button
        onClick={handleEdit}
        className={value}
      >
        {set.weight || "–"}
        <span className="text-[10px] font-normal text-muted-foreground">kg</span>
      </button>
      <button
        onClick={handleEdit}
        className={value}
      >
        {set.reps || "–"}
        <span className="text-[10px] font-normal text-muted-foreground">reps</span>
      </button>
      <button
        onClick={handleEdit}
        className="num h-11 rounded-md text-center text-xs text-muted-foreground hover:bg-secondary/60"
      >
        {set.rest != null && set.rest > 0 ? fmtRest(set.rest) : "—"}
      </button>
      <button
        onClick={() => onDelete(exId, set.id)}
        className="flex h-11 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        aria-label={`Delete set ${index}`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      <button
        onClick={() => onToggle(exId, set.id)}
        aria-label={set.done ? `Mark set ${index} not done` : `Mark set ${index} done`}
        aria-pressed={set.done}
        className={cn(
          "flex h-11 w-11 items-center justify-center rounded-xl transition-all",
          set.done
            ? "gradient-primary text-white shadow-soft"
            : "bg-secondary text-muted-foreground hover:bg-secondary/70 ring-inset-border"
        )}
      >
        {isPR ? <Trophy className="h-[18px] w-[18px]" /> : <Check className="h-[18px] w-[18px]" strokeWidth={3} />}
      </button>
    </div>
  )
})

function Hint({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={cn("min-w-0 flex-1 rounded-lg px-2.5 py-2", highlight ? "tint-blue" : "bg-secondary")}>
      <p className={cn("text-[11px] leading-tight", !highlight && "text-muted-foreground")}>{label}</p>
      <p className="num truncate text-sm font-bold">{value}</p>
    </div>
  )
}

// Targets are free text: "8", "8-12", but also things like "AMRAP".
function fmtLast(past: ExerciseHistory | undefined) {
  if (past?.last === undefined) return "–"
  return past.last ? fmtLift(past.last) : "First time"
}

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
