import type { ExerciseLog, Routine } from "./types"
import { plural } from "./utils"

export type Lift = { weight: number; reps: number }

// How an exercise stood before a given workout. `null` means there was nothing
// logged yet; left out means it couldn't be looked up.
export type ExerciseHistory = { last?: Lift | null; best?: Lift | null }

export function estimated1RM(weight: number, reps: number) {
  if (weight <= 0 || reps <= 0) return 0
  if (reps === 1) return weight
  // Brzycki — more conservative than Epley for low-to-mid reps.
  if (reps <= 10) return (weight * 36) / (37 - reps)
  // Above 10 reps, Brzycki's denominator drives the estimate too high; fall
  // back to Epley which is more conservative in that range.
  return weight * (1 + reps / 30)
}

const strength = (l: Lift) => estimated1RM(l.weight, l.reps)

export function beats(lift: Lift, previous: Lift | null) {
  return strength(lift) > (previous ? strength(previous) : 0)
}

export function topSet<T extends Lift>(sets: T[]): T | null {
  return sets.reduce<T | null>((top, s) => {
    if (!top || beats(s, top)) return s
    return strength(s) === strength(top) && s.reps > top.reps ? s : top
  }, null)
}

export function fmtLift({ weight, reps }: Lift) {
  return weight > 0 ? `${weight} kg × ${reps}` : plural(reps, "rep")
}

function repRange(sets: { reps: number }[]) {
  const reps = sets.map((s) => s.reps)
  const [low, high] = [Math.min(...reps), Math.max(...reps)]
  return low === high ? `${low}` : `${low}-${high}`
}

// What a routine should start with next time: the sets ticked this time. An
// exercise that was skipped is left out, so it keeps the target it had.
export function targetsFrom(logs: ExerciseLog[]): Routine["exercises"] {
  return logs.flatMap((log) => {
    const done = log.sets.filter((s) => s.done)
    if (done.length === 0) return []
    return [{ exerciseId: log.exercise.id, sets: done.length, targetReps: repRange(done) }]
  })
}

// Puts an exercise into a routine in the spot it had in the workout: straight
// after the nearest exercise above it there that the routine also has.
export function withExerciseKept(
  exercises: Routine["exercises"],
  { exerciseId, sets, targetReps }: Routine["exercises"][number],
  workoutOrder: string[],
): Routine["exercises"] {
  const above = workoutOrder.slice(0, workoutOrder.indexOf(exerciseId)).reverse()
    .find((id) => exercises.some((e) => e.exerciseId === id))
  const at = exercises.findIndex((e) => e.exerciseId === above) + 1
  return [...exercises.slice(0, at), { exerciseId, sets, targetReps }, ...exercises.slice(at)]
}

const isRepRange = (reps: string) => /^\d+(\s*[–-]\s*\d+)?$/.test(reps.trim())

export function fmtSets(sets: number, reps: string) {
  return `${sets} × ${isRepRange(reps) ? reps.replace(/\s*[–-]\s*/, "–").trim() : reps}`
}

export function fmtTarget(sets: number, reps: string) {
  return fmtSets(sets, reps) + (isRepRange(reps) ? " reps" : "")
}

export type WorkoutSummary = {
  title: string
  minutes: number
  sets: number
  reps: number
  exercises: { id: string; exerciseId: string; name: string; sets: number; targetReps: string; top: Lift }[]
  records: { id: string; name: string; lift: Lift; previous: Lift | null }[]
  // Every exercise in the workout, in the order they were listed.
  order: string[]
  // Some exercises' history couldn't be loaded, so there may be more records.
  incomplete: boolean
}

export function summarise(
  title: string,
  minutes: number,
  logs: ExerciseLog[],
  history: Record<string, ExerciseHistory>,
): WorkoutSummary {
  const summary: WorkoutSummary = {
    title, minutes, sets: 0, reps: 0, exercises: [], records: [], incomplete: false,
    order: logs.map((l) => l.exercise.id),
  }
  for (const log of logs) {
    const done = log.sets.filter((s) => s.done)
    const top = topSet(done)
    if (!top) continue
    const { id, name } = log.exercise
    summary.sets += done.length
    summary.reps += done.reduce((n, s) => n + s.reps, 0)
    summary.exercises.push({
      id: log.id, exerciseId: id, name, sets: done.length, targetReps: repRange(done), top,
    })
    const best = history[id]?.best
    if (best === undefined) summary.incomplete = true
    else if (beats(top, best)) summary.records.push({ id: log.id, name, lift: top, previous: best })
  }
  return summary
}
