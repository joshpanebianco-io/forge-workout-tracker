import type { Row, Tables } from "./fake-postgrest"

export const USER_ID = "00000000-0000-4000-8000-000000000001"

const CATALOGUE: [id: string, name: string, muscle: string, equipment: string][] = [
  ["ex-bench", "Bench Press", "Chest", "Barbell"],
  ["ex-ohp", "Overhead Press", "Shoulders", "Barbell"],
  ["ex-pushdown", "Triceps Pushdown", "Triceps", "Cable"],
  ["ex-row", "Seated Row", "Back", "Cable"],
]

export function minutesAgo(min: number) {
  return new Date(Date.now() - min * 60_000).toISOString()
}

export function seedTables(): Tables {
  return {
    exercises: CATALOGUE.map(([id, name, muscle, equipment]) => ({ id, name, muscle, equipment, user_id: null })),
    routines: [{
      id: "rt-push", user_id: USER_ID, name: "Push Day", description: "", schedule: "Mon",
      color: "from-blue-500 to-indigo-500", position: 1,
    }],
    routine_exercises: ["ex-bench", "ex-ohp", "ex-pushdown"].map((exercise_id, i) => ({
      id: `re-${i}`, routine_id: "rt-push", exercise_id, position: i + 1, target_sets: 2, target_reps: "8",
    })),
    profiles: [{ id: USER_ID, name: "Test Lifter", handle: "@test", bodyweight_kg: 80, goal: "Strength", joined_at: minutesAgo(500_000) }],
  }
}

export function addWorkout(tables: Tables, opts: {
  id: string
  title?: string
  startedAt: string
  endedAt?: string | null
  durationMin?: number | null
  exerciseId?: string
  sets?: { weight: number; reps: number; done: boolean }[]
}): Row {
  const weId = `we-${opts.id}`
  const workout: Row = {
    id: opts.id, user_id: USER_ID, title: opts.title ?? "Push Day", routine_id: "rt-push",
    started_at: opts.startedAt, ended_at: opts.endedAt ?? null, duration_min: opts.durationMin ?? null,
  }
  ;(tables.workouts ??= []).push(workout)
  ;(tables.workout_exercises ??= []).push({
    id: weId, workout_id: opts.id, exercise_id: opts.exerciseId ?? "ex-bench", position: 1, notes: null,
  })
  ;(tables.sets ??= []).push(...(opts.sets ?? [{ weight: 100, reps: 5, done: true }]).map((s, i) => ({
    id: `set-${opts.id}-${i + 1}`, workout_exercise_id: weId, set_number: i + 1,
    weight_kg: s.weight, reps: s.reps, rest_seconds: 90, done: s.done,
  })))
  return workout
}

export function fakeSession() {
  return {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    token_type: "bearer",
    expires_in: 604_800,
    expires_at: Math.floor(Date.now() / 1000) + 604_800,
    user: { id: USER_ID, email: "test@example.com", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: minutesAgo(500_000) },
  }
}
