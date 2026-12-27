import type { ExerciseLog } from "./types"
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

// What a routine should start with next time: the sets ticked this time. An
// exercise that was skipped is left out, so it keeps the target it had.
export function targetsFrom(logs: ExerciseLog[]) {
  return logs.flatMap((log) => {
    const reps = log.sets.filter((s) => s.done).map((s) => s.reps)
    if (reps.length === 0) return []
    const [low, high] = [Math.min(...reps), Math.max(...reps)]
    return [{
      exerciseId: log.exercise.id,
      sets: reps.length,
      targetReps: low === high ? `${low}` : `${low}-${high}`,
    }]
  })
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
  exercises: { id: string; name: string; sets: number; top: Lift }[]
  records: { id: string; name: string; lift: Lift; previous: Lift | null }[]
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
  }
  for (const log of logs) {
    const done = log.sets.filter((s) => s.done)
    const top = topSet(done)
    if (!top) continue
    const { id, name } = log.exercise
    summary.sets += done.length
    summary.reps += done.reduce((n, s) => n + s.reps, 0)
    summary.exercises.push({ id: log.id, name, sets: done.length, top })
    const best = history[id]?.best
    if (best === undefined) summary.incomplete = true
    else if (beats(top, best)) summary.records.push({ id: log.id, name, lift: top, previous: best })
  }
  return summary
}
