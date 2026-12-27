import { savedUserId, supabase } from "./supabase"
import { idbGet, idbSet } from "./idb"
import { isOnline, onNetworkChange } from "./network"

// Persisted, replayable mutation queue. The shape is intentionally narrow —
// each entry serializes only the data needed to execute the mutation against
// Supabase. No closures, no React state, no DOM references — that way the
// queue survives reloads and the entries can be replayed by a "fresh" client
// after the original tab is gone.
//
// Every write takes the same path, online or not: it's stored here, sent in
// order, and removed only once the server has accepted or refused it. So
// closing the app, or losing signal, half-way through a save never loses it.
//
// Inserts pre-generate their own UUIDs in the caller so that optimistic UI
// state already knows the row id by the time the server inserts it. When the
// queue drains, the server accepts the explicit id — Supabase honors `id` in
// INSERT payloads — and FK references from later queued rows (e.g. sets that
// reference a workout_exercise that's also queued) stay consistent.

const QUEUE_KEY = "q:mutations:v1"
const REFUSED_KEY = "q:refused:v1"
// The change is stored by now, so a slow save shouldn't hold up the screen.
const PATIENCE_MS = 4_000
const FIRST_RETRY_MS = 2_000
const LAST_RETRY_MS = 5 * 60_000

export type MutationKind =
  | "toggleSetDone"
  | "updateSet"
  | "updateSets"
  | "deleteSet"
  | "addSet"
  | "finishWorkout"
  | "updateWorkoutTitle"
  | "discardWorkout"
  | "addExerciseToWorkout"
  | "removeExerciseFromWorkout"
  | "reorderExercises"
  | "updateProfile"
  | "createExercise"
  | "deleteExercise"
  | "renameExerciseOverride"
  | "renameExerciseOwn"
  | "createRoutine"
  | "updateRoutine"
  | "updateRoutineTargets"
  | "deleteRoutine"
  | "reorderRoutines"
  | "startEmptyWorkout"
  | "startWorkoutFromRoutine"

type SetRowPatch = { weight_kg?: number; reps?: number; rest_seconds?: number | null; done?: boolean }

type QueueEntry = {
  id: string
  kind: MutationKind
  payload: unknown
  // Whoever made the change. Missing on entries queued before 1.1.37.
  userId?: string | null
  createdAt: number
  attempts: number
  lastError?: string
}

export type RefusedChange = { id: string; kind: MutationKind; userId: string; message: string }

let memQueue: QueueEntry[] | null = null
let queueLoadPromise: Promise<void> | null = null
let drainPromise: Promise<void> | null = null
const queueListeners = new Set<(len: number) => void>()
// Fired after a drain that sent changes nobody was waiting on any more. Lets
// the data layer pulse revalidation so mounted hooks pick up whatever was just
// synced: on reconnect, on a cold start, or after a slow save.
const drainCompleteListeners = new Set<() => void>()

// Callers of runMutation still waiting to hear how their change went.
const waiting = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>()
let failures = 0
let struggling = false
let retryTimer: ReturnType<typeof setTimeout> | undefined
let refused: RefusedChange[] = []
const statusListeners = new Set<() => void>()

// Changes made by another account on this device wait until it signs in again.
function mine(): QueueEntry[] {
  const userId = savedUserId()
  return userId ? (memQueue ?? []).filter((e) => !e.userId || e.userId === userId) : []
}

function notifyStatusChanged() {
  statusListeners.forEach((l) => l())
}

function notifyQueueChanged() {
  const len = mine().length
  queueListeners.forEach((l) => l(len))
  notifyStatusChanged()
}

function notifyDrainComplete() {
  drainCompleteListeners.forEach((cb) => {
    try { cb() } catch { /* ignore */ }
  })
}

// Read memQueue after this rather than returning it here: by the time the caller
// carried on, it could have been replaced.
async function loadQueue(): Promise<void> {
  if (memQueue) return
  queueLoadPromise ??= idbGet<QueueEntry[]>(QUEUE_KEY).then((stored) => { memQueue = stored ?? [] })
  return queueLoadPromise
}

async function persistQueue() {
  if (!memQueue) return
  await idbSet(QUEUE_KEY, memQueue)
}

function isNetworkError(e: unknown): boolean {
  if (!e) return false
  const err = e as { message?: string; name?: string; cause?: unknown }
  const msg = String(err.message ?? err)
  if (/network|fetch|failed to fetch|networkerror|load failed|timeout|offline/i.test(msg)) {
    return true
  }
  if (err.name === "TypeError" && /fetch/i.test(msg)) return true
  if (err.name === "AbortError") return true
  return false
}

// A replayed insert can find its own row already there: the first attempt
// reached the server but the connection dropped before the reply, or before
// the next insert in the same entry. Row ids are generated on this device, so
// a primary-key clash can only be that earlier attempt — carry on to whatever
// is left instead of failing (and eventually dropping) the whole entry.
function throwUnlessReplayed(error: { code?: string; message: string } | null) {
  if (!error) return
  if (error.code === "23505" && /_pkey"/.test(error.message)) return
  throw error
}

// --------------------------------------------------------------------------
// Mutation executors — one per kind. These are intentionally read-free; any
// data that needs to be looked up must be baked into the payload at enqueue
// time so replay is deterministic.
// --------------------------------------------------------------------------
async function executeMutation(kind: MutationKind, payload: any): Promise<void> {
  switch (kind) {
    case "toggleSetDone": {
      const { error } = await supabase
        .from("sets")
        .update({ done: payload.done })
        .eq("id", payload.setId)
      if (error) throw error
      return
    }
    case "updateSets": {
      const updates = payload.updates as { ids: string[]; patch: SetRowPatch }[]
      for (const { ids, patch } of updates) {
        const { error } = await supabase.from("sets").update(patch).in("id", ids)
        if (error) throw error
      }
      return
    }
    // No longer created, but a device may still have some queued from before.
    case "updateSet": {
      const { error } = await supabase
        .from("sets")
        .update(payload.patch)
        .eq("id", payload.setId)
      if (error) throw error
      return
    }
    case "deleteSet": {
      const { error } = await supabase
        .from("sets")
        .delete()
        .eq("id", payload.setId)
      if (error) throw error
      return
    }
    case "addSet": {
      const { error } = await supabase.from("sets").insert({
        id: payload.id,
        workout_exercise_id: payload.workoutExerciseId,
        set_number: payload.setNumber,
        weight_kg: payload.weight,
        reps: payload.reps,
        rest_seconds: payload.rest,
        done: payload.done ?? false,
      })
      throwUnlessReplayed(error)
      return
    }
    case "finishWorkout": {
      let query = supabase
        .from("workouts")
        .update({ ended_at: payload.endedAt, duration_min: payload.durationMin })
        .eq("id", payload.workoutId)
      // Auto-close must never overwrite a real finish made on another device.
      if (payload.onlyIfOpen) query = query.is("ended_at", null)
      const { error } = await query
      if (error) throw error
      return
    }
    case "updateWorkoutTitle": {
      const { error } = await supabase
        .from("workouts")
        .update({ title: payload.title })
        .eq("id", payload.workoutId)
      if (error) throw error
      return
    }
    case "discardWorkout": {
      const { error } = await supabase
        .from("workouts")
        .delete()
        .eq("id", payload.workoutId)
      if (error) throw error
      return
    }
    case "addExerciseToWorkout": {
      const { error: weErr } = await supabase
        .from("workout_exercises")
        .insert({
          id: payload.workoutExerciseId,
          workout_id: payload.workoutId,
          exercise_id: payload.exerciseId,
          position: payload.position,
        })
      throwUnlessReplayed(weErr)
      // Entries queued offline before 1.1.36 hold a single set.
      const sets: { id: string; setNumber: number; weight: number; reps: number; rest: number | null }[] =
        payload.sets ?? [{
          id: payload.initialSetId, setNumber: 1,
          weight: payload.initialWeight, reps: payload.initialReps, rest: payload.initialRest,
        }]
      const { error: sErr } = await supabase.from("sets").insert(sets.map((s) => ({
        id: s.id,
        workout_exercise_id: payload.workoutExerciseId,
        set_number: s.setNumber,
        weight_kg: s.weight,
        reps: s.reps,
        rest_seconds: s.rest,
        done: false,
      })))
      throwUnlessReplayed(sErr)
      return
    }
    case "removeExerciseFromWorkout": {
      const { error } = await supabase
        .from("workout_exercises")
        .delete()
        .eq("id", payload.workoutExerciseId)
      if (error) throw error
      return
    }
    case "reorderExercises": {
      const { error } = await supabase
        .from("workout_exercises")
        .upsert(payload.rows, { onConflict: "id" })
      if (error) throw error
      return
    }
    case "updateProfile": {
      const { error } = await supabase
        .from("profiles")
        .upsert(
          { id: payload.userId, ...payload.patch, updated_at: new Date().toISOString() },
          { onConflict: "id" },
        )
      if (error) throw error
      return
    }
    case "createExercise": {
      const { error } = await supabase.from("exercises").insert({
        id: payload.id,
        user_id: payload.userId,
        name: payload.name,
        muscle: payload.muscle,
        equipment: payload.equipment,
      })
      throwUnlessReplayed(error)
      return
    }
    case "deleteExercise": {
      const { error } = await supabase
        .from("exercises")
        .delete()
        .eq("id", payload.exerciseId)
      if (error) throw error
      return
    }
    case "renameExerciseOverride": {
      const { error } = await supabase.from("exercise_overrides").upsert(
        {
          user_id: payload.userId,
          exercise_id: payload.exerciseId,
          name: payload.name,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,exercise_id" },
      )
      if (error) throw error
      return
    }
    case "renameExerciseOwn": {
      const { error } = await supabase
        .from("exercises")
        .update({ name: payload.name })
        .eq("id", payload.exerciseId)
      if (error) throw error
      return
    }
    case "createRoutine": {
      const { error: rErr } = await supabase.from("routines").insert({
        id: payload.id,
        user_id: payload.userId,
        name: payload.name,
        description: payload.description,
        schedule: payload.schedule,
        color: payload.color,
        position: payload.position,
      })
      throwUnlessReplayed(rErr)
      if (payload.exercises.length > 0) {
        const { error: reErr } = await supabase
          .from("routine_exercises")
          .insert(payload.exercises)
        // These rows have no ids of their own. The routine is new, so a place
        // that's already taken was filled by an earlier attempt.
        if (reErr && reErr.code !== "23505") throw reErr
      }
      return
    }
    case "updateRoutine": {
      const { error } = await supabase.rpc("update_routine_with_exercises", {
        p_routine_id: payload.routineId,
        p_name: payload.name,
        p_description: payload.description,
        p_schedule: payload.schedule,
        p_color: payload.color,
        p_exercises: payload.exercises,
      })
      if (error) throw error
      return
    }
    case "updateRoutineTargets": {
      const targets = payload.targets as { exerciseId: string; sets: number; targetReps: string }[]
      const results = await Promise.all(targets.map((t) => supabase
        .from("routine_exercises")
        .update({ target_sets: t.sets, target_reps: t.targetReps })
        .eq("routine_id", payload.routineId)
        .eq("exercise_id", t.exerciseId)))
      for (const { error } of results) if (error) throw error
      return
    }
    case "deleteRoutine": {
      const { error } = await supabase
        .from("routines")
        .delete()
        .eq("id", payload.routineId)
      if (error) throw error
      return
    }
    case "reorderRoutines": {
      // Two-pass so UNIQUE(user_id, position) can't get tripped during the swap.
      const ids = payload.orderedIds as string[]
      for (let i = 0; i < ids.length; i++) {
        const { error } = await supabase
          .from("routines")
          .update({ position: -(i + 1) })
          .eq("id", ids[i])
        if (error) throw error
      }
      for (let i = 0; i < ids.length; i++) {
        const { error } = await supabase
          .from("routines")
          .update({ position: i + 1 })
          .eq("id", ids[i])
        if (error) throw error
      }
      return
    }
    case "startEmptyWorkout": {
      const { error } = await supabase.from("workouts").insert({
        id: payload.id,
        user_id: payload.userId,
        title: payload.title,
        started_at: payload.startedAt,
      })
      throwUnlessReplayed(error)
      return
    }
    case "startWorkoutFromRoutine": {
      const { error: wErr } = await supabase.from("workouts").insert({
        id: payload.workoutId,
        user_id: payload.userId,
        routine_id: payload.routineId,
        title: payload.title,
        started_at: payload.startedAt,
      })
      throwUnlessReplayed(wErr)
      type WeRow = {
        workoutExerciseId: string
        exerciseId: string
        position: number
        sets: Array<{ id: string; setNumber: number; weight: number; reps: number; rest: number | null }>
      }
      const weRows = payload.workoutExercises as WeRow[]
      if (weRows.length > 0) {
        const { error: weErr } = await supabase.from("workout_exercises").insert(
          weRows.map((we) => ({
            id: we.workoutExerciseId,
            workout_id: payload.workoutId,
            exercise_id: we.exerciseId,
            position: we.position,
          })),
        )
        throwUnlessReplayed(weErr)
        const setRows = weRows.flatMap((we) =>
          we.sets.map((s) => ({
            id: s.id,
            workout_exercise_id: we.workoutExerciseId,
            set_number: s.setNumber,
            weight_kg: s.weight,
            reps: s.reps,
            rest_seconds: s.rest,
            done: false,
          })),
        )
        if (setRows.length > 0) {
          const { error: sErr } = await supabase.from("sets").insert(setRows)
          throwUnlessReplayed(sErr)
        }
      }
      return
    }
    default: {
      const _exhaustive: never = kind
      throw new Error(`Unknown mutation kind: ${_exhaustive}`)
    }
  }
}

// --------------------------------------------------------------------------
// Public API
// --------------------------------------------------------------------------

// Resolves once the change is saved, or is stored and will be sent later.
// Rejects only if the server refuses it while the caller is still waiting, so
// the caller can undo it on screen.
export async function runMutation(
  kind: MutationKind,
  payload: unknown,
): Promise<void> {
  await loadQueue()
  const entry: QueueEntry = {
    id: crypto.randomUUID(), kind, payload, userId: savedUserId(), createdAt: Date.now(), attempts: 0,
  }
  const outcome = isOnline() && !struggling
    ? new Promise<void>((resolve, reject) => waiting.set(entry.id, { resolve, reject }))
    : null
  outcome?.catch(() => { /* handled below, once stored */ })
  memQueue = [...memQueue!, entry]
  notifyQueueChanged()
  const stored = persistQueue()
  drainQueue()
  await stored
  if (!outcome) return

  const patience = setTimeout(() => {
    struggling = true
    waiting.get(entry.id)?.resolve()
    waiting.delete(entry.id)
  }, PATIENCE_MS)
  try {
    await outcome
  } finally {
    clearTimeout(patience)
  }
}

// Send what's stored, oldest first. Safe to call at any time: a second caller
// gets the run already under way, which also picks up anything added since.
export function drainQueue(): Promise<void> {
  drainPromise ??= drain()
  return drainPromise
}

async function drain(): Promise<void> {
  let sentLater = false
  try {
    await loadQueue()
    for (let entry = mine()[0]; entry && isOnline(); entry = mine()[0]) {
      let refusal: unknown = null
      try {
        await executeMutation(entry.kind, entry.payload)
      } catch (e) {
        if (isNetworkError(e)) {
          entry.attempts++
          entry.lastError = (e as { message?: string }).message ?? String(e)
          await persistQueue()
          retryLater()
          break
        }
        refusal = e
      }
      failures = 0
      struggling = false
      clearTimeout(retryTimer)
      memQueue = memQueue!.filter((e) => e !== entry)
      // Before anyone hears back, so that a refetch of theirs isn't held up by it.
      notifyQueueChanged()
      const caller = waiting.get(entry.id)
      waiting.delete(entry.id)
      if (!caller) sentLater = true
      if (!refusal) caller?.resolve()
      else if (caller) caller.reject(refusal)
      else await recordRefusal(entry, refusal)
      await persistQueue()
    }
  } finally {
    waiting.forEach((caller) => caller.resolve())
    waiting.clear()
    drainPromise = null
  }
  if (sentLater) notifyDrainComplete()
}

function retryLater() {
  struggling = true
  clearTimeout(retryTimer)
  retryTimer = setTimeout(drainQueue, Math.min(FIRST_RETRY_MS * 2 ** failures, LAST_RETRY_MS))
  failures++
  notifyStatusChanged()
}

function retryNow() {
  failures = 0
  notifyQueueChanged()
  drainQueue()
}

async function recordRefusal(entry: QueueEntry, reason: unknown) {
  console.error(`The server refused a change (${entry.kind})`, reason)
  const message = (reason as { message?: string } | null)?.message ?? String(reason)
  refused = [...refused, { id: entry.id, kind: entry.kind, userId: entry.userId ?? savedUserId() ?? "", message }]
  notifyStatusChanged()
  await idbSet(REFUSED_KEY, refused)
}

export function subscribeSyncStatus(cb: () => void): () => void {
  statusListeners.add(cb)
  return () => { statusListeners.delete(cb) }
}

// Changes the server refused after the app had already moved on.
export const getRefusedChanges = () => refused

export async function dismissRefusedChanges(userId: string): Promise<void> {
  refused = refused.filter((r) => r.userId !== userId)
  notifyStatusChanged()
  await idbSet(REFUSED_KEY, refused)
}

// Online, but the last few tries to send something didn't get through.
export const isSyncStuck = () => failures > 1 && mine().length > 0

export const isAllSent = () => mine().length === 0

// How many of this user's changes the server doesn't have yet.
export async function getQueueLength(): Promise<number> {
  await loadQueue()
  return mine().length
}

export function subscribeQueueLength(cb: (n: number) => void): () => void {
  queueListeners.add(cb)
  // Fire current value once on subscribe
  loadQueue().then(() => cb(mine().length)).catch(() => {})
  return () => { queueListeners.delete(cb) }
}

// Subscribe to "the queue just finished draining" events. The data layer uses
// this to pulse revalidation so hooks refetch server state synced by the drain.
export function onDrainComplete(cb: () => void): () => void {
  drainCompleteListeners.add(cb)
  return () => { drainCompleteListeners.delete(cb) }
}

// Forget this user's unsent changes.
export async function clearQueue(): Promise<void> {
  await loadQueue()
  const gone = new Set(mine())
  memQueue = memQueue!.filter((e) => !gone.has(e))
  notifyQueueChanged()
  await persistQueue()
}

onNetworkChange((online) => { if (online) retryNow() })

if (typeof window !== "undefined") {
  idbGet<RefusedChange[]>(REFUSED_KEY).then((stored) => {
    if (!stored?.length) return
    refused = [...stored, ...refused]
    notifyStatusChanged()
  })
  // Phones pause timers in the background, so a retry may be long overdue.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") retryNow()
  })
  // Signing in, or renewing a sign-in, can be what stored changes were waiting
  // for. Supabase deadlocks if it's called from inside this callback.
  supabase.auth.onAuthStateChange((event) => {
    if (event !== "INITIAL_SESSION") setTimeout(retryNow, 0)
  })
  // Drain on initial load in case a previous session left work pending.
  // Defer past startup so we don't compete with first paint.
  setTimeout(drainQueue, 500)
}
