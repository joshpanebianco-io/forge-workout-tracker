import * as React from "react"
import { supabase } from "./supabase"
import { useAuth } from "./auth"
import {
  addDays, startOfWeek, startOfMonth, startOfDay, localDayKey, localMonthKey, weekStreak,
} from "./utils"
import {
  NO_STATS, historyStatsAsOf, periodStart, statsAsOf, weeksCovered,
  type HistoryStats, type Stats, type TrendsPeriod,
} from "./stats"
import { onDayChange, useToday } from "./today"
import { beats, estimated1RM, targetsFrom, topSet, type ExerciseHistory, type Lift } from "./lifts"
import { MAX_SESSION_MIN, sessionDeadline } from "./session-limit"
import { readCache, writeCache, dropUserCache } from "./cache"
import {
  runMutation, drainQueue, getQueueLength, subscribeQueueLength, subscribePendingWrites, onDrainComplete,
} from "./mutation-queue"
import { isOnline } from "./network"
import type {
  Exercise, ExerciseLog, MuscleGroup, PR, Routine, SetEntry, Workout,
} from "./types"

type EquipmentDB = Exercise["equipment"]

function rowToExercise(
  r: { id: string; name: string; muscle: string; equipment: string; user_id?: string | null },
  overrides?: Map<string, string>,
): Exercise {
  return {
    id: r.id,
    name: overrides?.get(r.id) ?? r.name,
    muscle: r.muscle as MuscleGroup,
    equipment: r.equipment as EquipmentDB,
    userId: r.user_id ?? null,
  }
}

// ---------------------------------------------------------------------
// per-user exercise name overrides
// ---------------------------------------------------------------------
let overridesCache: { userId: string; map: Map<string, string> } | null = null
let overridesInflight: { userId: string; epoch: number; promise: Promise<Map<string, string>> } | null = null
const overrideListeners = new Set<() => void>()
let overrideEpoch = 0

function invalidateOverrides() {
  overridesCache = null
  mutationSeq++
  overrideEpoch++
  overrideListeners.forEach((cb) => cb())
}

async function getOverridesMap(userId: string): Promise<Map<string, string>> {
  if (overridesCache?.userId === userId) return overridesCache.map
  // Several hooks need this map on the same screen, so they share one request.
  if (overridesInflight?.userId === userId && overridesInflight.epoch === overrideEpoch) {
    return overridesInflight.promise
  }
  const epoch = overrideEpoch
  const promise = (async () => {
    const { data, error } = await supabase
      .from("exercise_overrides")
      .select("exercise_id, name")
      .eq("user_id", userId)
    if (error) throw error
    const map = new Map<string, string>(
      (data ?? []).map((r) => [r.exercise_id, r.name]),
    )
    // A rename while this was in flight makes the result stale; don't keep it.
    if (epoch === overrideEpoch) overridesCache = { userId, map }
    return map
  })()
  const entry = { userId, epoch, promise }
  overridesInflight = entry
  promise.catch(() => { /* surfaced to the awaiting hooks */ }).finally(() => {
    if (overridesInflight === entry) overridesInflight = null
  })
  return promise
}

function useOverrideEpoch() {
  const [, set] = React.useState(overrideEpoch)
  React.useEffect(() => {
    const cb = () => set(overrideEpoch)
    overrideListeners.add(cb)
    return () => { overrideListeners.delete(cb) }
  }, [])
  return overrideEpoch
}

// ---------------------------------------------------------------------
// generic data hook with stale-while-revalidate persistence
//
// Cached fetch results are stored in two tiers:
//   1. In-memory Map → synchronous, zero-flicker on tab switches within a
//      session (the common path).
//   2. IndexedDB → survives app launch, offline reloads, and PWA cold start.
//
// On mount we check the memory cache synchronously; if there's a hit we
// render its data immediately with `loading: false`. If only IDB has it, the
// hydrate completes a tick later and we swap in cached data while the network
// fetch is still in flight. The network result, once it arrives, supersedes
// the cache and writes back to both tiers.
//
// `loading` only ever flips to true on first mount with no cache available.
// Refetches and dep changes keep the prior data visible.
// ---------------------------------------------------------------------
const memCache = new Map<string, unknown>()

// Live subscribers per cache key. When patchCache (or the fetcher's success
// path) writes a new value into memCache, we fan it out to every mounted
// useAsync that's reading the same key, so their React state stays in sync
// with the cache. Without this, optimistic offline mutations would update
// memCache/IDB but the components on screen would keep rendering the prior
// snapshot until the next remount or deps change.
const cacheChangeListeners = new Map<string, Set<() => void>>()

function subscribeCacheChange(key: string, cb: () => void): () => void {
  let set = cacheChangeListeners.get(key)
  if (!set) {
    set = new Set()
    cacheChangeListeners.set(key, set)
  }
  set.add(cb)
  return () => {
    const s = cacheChangeListeners.get(key)
    if (!s) return
    s.delete(cb)
    if (s.size === 0) cacheChangeListeners.delete(key)
  }
}

function notifyCacheChange(key: string) {
  const set = cacheChangeListeners.get(key)
  if (!set) return
  // Copy so a listener that unsubscribes itself doesn't perturb iteration.
  for (const cb of Array.from(set)) cb()
}

// Bumped by anything that can change what the server would return. Two hooks
// may share one in-flight fetch only while this hasn't moved.
let mutationSeq = 0
// Per-key count of optimistic writes. A fetch that started before a patch to
// its own key is carrying a pre-write snapshot and must not overwrite it.
const cachePatchSeq = new Map<string, number>()
const inflightFetches = new Map<string, { seq: number; promise: Promise<unknown> }>()

function sharedFetch<T>(key: string | null, fetcher: () => Promise<T>): Promise<T> {
  if (key === null) return fetcher()
  const existing = inflightFetches.get(key)
  if (existing && existing.seq === mutationSeq) return existing.promise as Promise<T>
  const entry = { seq: mutationSeq, promise: fetcher() }
  inflightFetches.set(key, entry)
  const release = () => {
    if (inflightFetches.get(key) === entry) inflightFetches.delete(key)
  }
  entry.promise.then(release, release)
  return entry.promise
}

// Reopening a tab reuses what was fetched in the last minute instead of asking
// again. Any write in between moves mutationSeq, which makes everything stale.
const FRESH_MS = 60_000
const fetchedAt = new Map<string, { seq: number; at: number }>()

function isFresh(key: string) {
  const f = fetchedAt.get(key)
  return f !== undefined && f.seq === mutationSeq && Date.now() - f.at < FRESH_MS
}

export function clearMemoryCache() {
  mutationSeq++
  memCache.clear()
}

// Apply an in-place update to a cached value (both memory + IDB tiers). Used
// by offline-capable mutations to keep the persisted cache consistent with
// the server intent — so that on reload, useActiveWorkout / useRoutines etc.
// see the optimistic state instead of the pre-mutation snapshot.
async function patchCache<T>(
  userId: string | null,
  key: string,
  updater: (prev: T | undefined) => T,
): Promise<T> {
  const inMem = memCache.get(key) as T | undefined
  const prev = inMem !== undefined ? inMem : await readCache<T>(userId, key)
  const next = updater(prev)
  mutationSeq++
  cachePatchSeq.set(key, (cachePatchSeq.get(key) ?? 0) + 1)
  memCache.set(key, next)
  notifyCacheChange(key)
  await writeCache(userId, key, next)
  return next
}

// Global revalidation pulse: every useAsync call listens. Bumping it forces
// all live hooks to re-run their fetcher in the background. We pulse on
// reconnect so the UI catches up to whatever the queue just synced.
let revalidateEpoch = 0
const revalidateListeners = new Set<() => void>()

function pulseRevalidation() {
  mutationSeq++
  revalidateEpoch++
  revalidateListeners.forEach((cb) => cb())
}

if (typeof window !== "undefined") {
  // Pulse revalidation every time the mutation queue finishes draining, so
  // mounted hooks refetch the freshly-synced server state instead of a
  // pre-drain snapshot. This fires for ALL drain triggers — reconnect (the
  // queue's own onNetworkChange handler), the cold-start replay, and a
  // foreground write that flushed queued predecessors — not just reconnect.
  // Waiting for the drain (rather than a fixed delay) means the refetch never
  // races ahead of the writes it's meant to observe.
  onDrainComplete(() => pulseRevalidation())
  onDayChange(pulseRevalidation)
}

// Module-level mirror of the mutation queue length. Reading it synchronously
// in useAsync lets us skip the network fetch while writes are still draining
// — otherwise a fetcher can race the queue and return a stale "row doesn't
// exist yet" response that overwrites the optimistic cache patch.
let currentQueueLen = 0
let currentPendingWrites = 0
if (typeof window !== "undefined") {
  subscribeQueueLength((n) => {
    if (n !== currentQueueLen) mutationSeq++
    currentQueueLen = n
  })
  subscribePendingWrites((n) => {
    if (n !== currentPendingWrites) mutationSeq++
    currentPendingWrites = n
  })
}

function useRevalidationEpoch() {
  const [, set] = React.useState(revalidateEpoch)
  React.useEffect(() => {
    const cb = () => set(revalidateEpoch)
    revalidateListeners.add(cb)
    return () => { revalidateListeners.delete(cb) }
  }, [])
  return revalidateEpoch
}

// Supabase truncates every response at a row cap (1,000 by default) without
// reporting an error, so anything that reads a user's whole history has to page
// through it. Pages are driven by the total count rather than by an assumed
// page size, which keeps this right if the project's cap is ever changed.
const PAGE_SIZE = 1000

async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{
    data: T[] | null
    count: number | null
    error: unknown
  }>,
): Promise<T[]> {
  const rows: T[] = []
  for (;;) {
    const { data, count, error } = await page(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) throw error
    rows.push(...(data ?? []))
    if (!data?.length || rows.length >= (count ?? 0)) return rows
  }
}

type CacheOpts = {
  // Stable key for this hook call. Composed from the hook name + relevant
  // params. Omit to opt out of persistence entirely.
  cacheKey?: string
  // Scopes the persisted entry per-user. Pass the current user id so two
  // accounts on the same device can't read each other's data.
  userId?: string | null
}

function useAsync<T>(
  fetcher: () => Promise<T>,
  deps: React.DependencyList,
  initial: T,
  opts?: CacheOpts,
) {
  const cacheKey = opts?.cacheKey
  const userId = opts?.userId ?? null
  const cacheEnabled = !!cacheKey
  const reconnectEpoch = useRevalidationEpoch()

  // Synchronous warm-cache lookup. If we have it in memory, render with it
  // immediately and skip the loading state.
  const memHit = cacheEnabled
    ? (memCache.get(cacheKey!) as T | undefined)
    : undefined

  const [data, setData] = React.useState<T>(
    memHit !== undefined ? memHit : initial,
  )
  const [loading, setLoading] = React.useState(memHit === undefined)
  const [error, setError] = React.useState<string | null>(null)
  const [version, setVersion] = React.useState(0)
  const settledRef = React.useRef(memHit !== undefined)
  const fetchKey = cacheEnabled ? `${userId ?? "_"}:${cacheKey}` : null

  // Switching to a key we already hold (another week, another period) shows it
  // at once rather than leaving the previous key's rows up until a fetch lands.
  const [dataKey, setDataKey] = React.useState(cacheKey)
  if (dataKey !== cacheKey) {
    setDataKey(cacheKey)
    if (memHit !== undefined) setData(memHit)
  }

  const lastVersionRef = React.useRef(version)
  React.useEffect(() => {
    const forced = version !== lastVersionRef.current
    lastVersionRef.current = version
    let cancelled = false
    let networkSettled = false

    // Kick off IDB hydrate in parallel with the network. If the cached value
    // arrives before the network resolves, surface it so the user sees real
    // data fast — but ignore it once fresh data lands.
    if (cacheEnabled && memHit === undefined) {
      readCache<T>(userId, cacheKey!).then((cached) => {
        if (cancelled || cached === undefined || networkSettled) return
        memCache.set(cacheKey!, cached)
        setData(cached)
        if (!settledRef.current) {
          settledRef.current = true
          setLoading(false)
        }
      }).catch(() => { /* ignore */ })
    }

    // Don't run the fetcher when:
    //  (a) we're offline — the Workbox cache (or a raw fetch error) would
    //      otherwise overwrite optimistic patches; or
    //  (b) we have local data already AND there are queued writes pending —
    //      the server doesn't have them yet, so a fetch would return a
    //      pre-write snapshot (e.g. an offline-finished workout looks like
    //      "not found", `null` overwrites the optimistic Workout, and the
    //      detail sheet gets stuck on its loading state). pulseRevalidation
    //      fires once the queue drains, re-runs this effect, and lets the
    //      fetcher pick up the now-synced server state.
    //  (c) a direct online write is mid-round-trip — a fetch that starts now
    //      could return a pre-write snapshot and clobber the optimistic value
    //      we just applied (e.g. a tab remount racing a set toggle). The
    //      optimistic cache is already correct, so skipping the fetch is safe.
    //  (d) what we have was fetched moments ago and nothing has changed since.
    //      An explicit refetch() always goes through.
    const fresh = memHit !== undefined && !forced && fetchKey !== null && isFresh(fetchKey)
    const queueBlocked =
      memHit !== undefined && (currentQueueLen > 0 || currentPendingWrites > 0)
    if (!isOnline() || queueBlocked || fresh) {
      // Leave networkSettled false: no network result is coming, so the IDB
      // hydrate above is the only source of data on an offline cold start.
      if (!settledRef.current) {
        if (memHit !== undefined) {
          settledRef.current = true
          setLoading(false)
        } else {
          // No mem hit — IDB hydrate above may still resolve. If it doesn't
          // (no cache at all yet), settle on a short timer so we don't spin
          // forever.
          const t = setTimeout(() => {
            if (cancelled || settledRef.current) return
            settledRef.current = true
            setLoading(false)
          }, 150)
          return () => { cancelled = true; clearTimeout(t) }
        }
      }
      return () => { cancelled = true }
    }

    const patchSeq = cacheEnabled ? cachePatchSeq.get(cacheKey!) : undefined
    const startSeq = mutationSeq
    sharedFetch(fetchKey, fetcher)
      .then((d) => {
        if (cancelled) return
        // Only a successful load outranks the saved copy; a failed one leaves
        // it free to show.
        networkSettled = true
        if (cacheEnabled && cachePatchSeq.get(cacheKey!) !== patchSeq) {
          setVersion((v) => v + 1)
          return
        }
        setData(d)
        setError(null)
        if (cacheEnabled) {
          memCache.set(cacheKey!, d)
          fetchedAt.set(fetchKey!, { seq: startSeq, at: Date.now() })
          writeCache(userId, cacheKey!, d).catch(() => { /* ignore */ })
          // Fan out the fresh value to any other hooks reading the same key
          // (e.g., the home screen and the workout screen both subscribing
          // to "active"). The notifying hook is in the listener set too,
          // but setData with the same reference React-bails-out cheaply.
          notifyCacheChange(cacheKey!)
        }
      })
      .catch((e) => {
        if (cancelled) return
        // Only surface the error if we have nothing to show. Cached data is
        // better than an error banner when the user is briefly offline.
        if (memHit === undefined && !settledRef.current) {
          setError(e?.message ?? String(e))
        }
      })
      .finally(() => {
        if (cancelled) return
        if (!settledRef.current) {
          settledRef.current = true
          setLoading(false)
        }
      })

    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, reconnectEpoch])

  // Subscribe to direct memCache writes so optimistic mutations (patchCache)
  // immediately flow into the data state without waiting for a refetch.
  // Runs independently of the fetcher effect so we don't re-subscribe on
  // every deps change unrelated to the cache key.
  React.useEffect(() => {
    if (!cacheEnabled) return
    return subscribeCacheChange(cacheKey!, () => {
      const v = memCache.get(cacheKey!) as T | undefined
      if (v === undefined) return
      setData(v)
      // First-mount fast path: a sync mutation that fires before the network
      // settles should still flip loading off.
      if (!settledRef.current) {
        settledRef.current = true
        setLoading(false)
      }
    })
  }, [cacheEnabled, cacheKey])

  const refetch = React.useCallback(() => setVersion((v) => v + 1), [])
  return { data, loading, error, refetch, setData }
}

// ---------------------------------------------------------------------
// exercises
// ---------------------------------------------------------------------
async function fetchExercises(userId: string | null): Promise<Exercise[]> {
  const [{ data, error }, overrides] = await Promise.all([
    supabase
      .from("exercises")
      .select("id, name, muscle, equipment, user_id")
      .order("name"),
    userId ? getOverridesMap(userId) : Promise.resolve(new Map<string, string>()),
  ])
  if (error) throw error
  return (data ?? [])
    .map((r) => rowToExercise(r, overrides))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function useExercises() {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<Exercise[]>(
    () => fetchExercises(user?.id ?? null),
    [user?.id, epoch], [], { cacheKey: "exercises", userId: user?.id ?? null },
  )
}

async function readExercises(userId: string | null): Promise<Exercise[] | undefined> {
  return (memCache.get("exercises") as Exercise[] | undefined)
    ?? await readCache<Exercise[]>(userId, "exercises")
}

// The exercise list is otherwise only loaded by the exercise picker, so a
// device that has never opened one would have no names to show for a routine
// started offline. Fetches only when nothing is cached.
export async function ensureExercisesCached(userId: string): Promise<void> {
  if (!isOnline() || (await readExercises(userId))) return
  const fresh = await sharedFetch(`${userId}:exercises`, () => fetchExercises(userId))
  if (memCache.has("exercises")) return
  memCache.set("exercises", fresh)
  notifyCacheChange("exercises")
  await writeCache(userId, "exercises", fresh)
}

// Name, muscle and equipment for the given exercises. Served from cache when
// it covers them all; otherwise asks the server, so an optimistic workout is
// never built from placeholder names while the real ones are a request away.
async function resolveExercises(
  userId: string | null,
  exerciseIds: string[],
): Promise<(id: string) => Exercise> {
  const byId = new Map((await readExercises(userId) ?? []).map((e) => [e.id, e]))
  if (isOnline() && exerciseIds.some((id) => !byId.has(id))) {
    try {
      const fresh = await sharedFetch(`${userId ?? "_"}:exercises`, () => fetchExercises(userId))
      for (const e of fresh) byId.set(e.id, e)
    } catch { /* fall through to whatever is cached */ }
  }
  return (id) => byId.get(id) ?? {
    id, name: "Exercise", muscle: "Full Body", equipment: "Barbell", userId: null,
  }
}

// ---------------------------------------------------------------------
// routines (with exercises)
// ---------------------------------------------------------------------
export function useRoutines() {
  const { user } = useAuth()
  return useAsync<Routine[]>(async () => {
    if (!user) return []
    const { data, error } = await supabase
      .from("routines")
      .select(`
        id, name, description, schedule, color, position,
        routine_exercises ( exercise_id, position, target_sets, target_reps )
      `)
      .order("position", { ascending: true })
    if (error) throw error
    return (data ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description ?? "",
      schedule: r.schedule ?? "",
      color: r.color ?? "from-blue-500 to-indigo-500",
      position: r.position ?? undefined,
      exercises: (r.routine_exercises ?? [])
        .sort((a: any, b: any) => a.position - b.position)
        .map((re: any) => ({
          exerciseId: re.exercise_id,
          sets: re.target_sets,
          targetReps: re.target_reps,
        })),
    }))
  }, [user?.id], [], { cacheKey: "routines", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// workouts
// ---------------------------------------------------------------------
const WORKOUT_SELECT = `
  id, title, started_at, ended_at, duration_min, routine_id,
  workout_exercises (
    id, position, notes, exercise_id,
    exercises ( id, name, muscle, equipment ),
    sets ( id, set_number, weight_kg, reps, rest_seconds, done )
  )
`

function rowToWorkout(w: any, overrides?: Map<string, string>): Workout {
  const exercises: ExerciseLog[] = (w.workout_exercises ?? [])
    .sort((a: any, b: any) => a.position - b.position)
    .map((we: any) => ({
      id: we.id,
      position: we.position,
      notes: we.notes ?? undefined,
      exercise: rowToExercise(we.exercises, overrides),
      sets: (we.sets ?? [])
        .sort((a: any, b: any) => a.set_number - b.set_number)
        .map(
          (s: any): SetEntry => ({
            id: s.id,
            setNumber: s.set_number,
            weight: Number(s.weight_kg),
            reps: s.reps,
            rest: s.rest_seconds ?? undefined,
            done: s.done,
          })
        ),
    }))

  return {
    id: w.id,
    title: w.title,
    date: w.started_at,
    durationMin: w.duration_min ?? 0,
    exercises,
    routineId: w.routine_id ?? undefined,
  }
}

export function useRecentWorkouts(limit = 20) {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<Workout[]>(async () => {
    if (!user) return []
    const [{ data, error }, overrides] = await Promise.all([
      supabase
        .from("workouts")
        .select(WORKOUT_SELECT)
        .order("started_at", { ascending: false })
        .limit(limit),
      getOverridesMap(user.id),
    ])
    if (error) throw error
    return (data ?? []).map((w) => rowToWorkout(w, overrides))
  }, [user?.id, limit, epoch], [], {
    cacheKey: `recent:${limit}`, userId: user?.id ?? null,
  })
}

export function useWeeklyWorkouts(weekStart: Date) {
  const { user } = useAuth()
  const startIso = weekStart.toISOString()
  const endIso = addDays(weekStart, 7).toISOString()
  const epoch = useOverrideEpoch()
  return useAsync<Workout[]>(async () => {
    if (!user) return []
    const [{ data, error }, overrides] = await Promise.all([
      supabase
        .from("workouts")
        .select(WORKOUT_SELECT)
        .gte("started_at", startIso)
        .lt("started_at", endIso)
        .order("started_at", { ascending: false }),
      getOverridesMap(user.id),
    ])
    if (error) throw error
    return (data ?? []).map((w) => rowToWorkout(w, overrides))
  }, [user?.id, startIso, endIso, epoch], [], {
    cacheKey: `weekly:${startIso}`, userId: user?.id ?? null,
  })
}

export function useWorkoutDates(start: Date, days: number) {
  const { user } = useAuth()
  const startIso = start.toISOString()
  const endIso = addDays(start, days).toISOString()
  return useAsync<string[]>(async () => {
    if (!user) return []
    const { data, error } = await supabase
      .from("workouts")
      .select("started_at, duration_min")
      .gte("started_at", startIso)
      .lt("started_at", endIso)
      .not("duration_min", "is", null)
    if (error) throw error
    return (data ?? []).map((r: any) => r.started_at)
  }, [user?.id, startIso, endIso], [], {
    cacheKey: `monthDates:${startIso}`, userId: user?.id ?? null,
  })
}

export function useActiveWorkout() {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<Workout | null>(async () => {
    if (!user) return null
    const [{ data, error }, overrides] = await Promise.all([
      supabase
        .from("workouts")
        .select(WORKOUT_SELECT)
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      getOverridesMap(user.id),
    ])
    if (error) throw error
    return data ? rowToWorkout(data, overrides) : null
  }, [user?.id, epoch], null, { cacheKey: "active", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// personal records
// ---------------------------------------------------------------------
export function usePersonalRecords() {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<PR[]>(async () => {
    if (!user) return []
    const [{ data, error }, overrides] = await Promise.all([
      supabase
        .from("personal_records")
        .select("exercise_id, weight_kg, reps, estimated_1rm, achieved_at, exercises(name)")
        .order("achieved_at", { ascending: false }),
      getOverridesMap(user.id),
    ])
    if (error) throw error
    return (data ?? []).map((r: any) => ({
      exerciseId: r.exercise_id,
      exerciseName: overrides.get(r.exercise_id) ?? r.exercises?.name ?? "",
      weight: Number(r.weight_kg),
      reps: r.reps,
      date: r.achieved_at,
      estimated1RM: Math.round(Number(r.estimated_1rm)),
    }))
  }, [user?.id, epoch], [], { cacheKey: "prs", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// profile
// ---------------------------------------------------------------------
export type Profile = {
  name: string
  handle: string
  weight: number
  bodyweightChange: number
  goal: string
  joined: string
}

export function useProfile() {
  const { user } = useAuth()
  return useAsync<Profile | null>(async () => {
    if (!user) return null
    const { data, error } = await supabase
      .from("profiles")
      .select("name, handle, bodyweight_kg, goal, joined_at")
      .eq("id", user.id)
      .maybeSingle()
    if (error) throw error
    return {
      name: data?.name ?? user.email?.split("@")[0] ?? "Lifter",
      handle: data?.handle ?? `@${(user.email ?? "user").split("@")[0]}`,
      weight: data?.bodyweight_kg ? Number(data.bodyweight_kg) : 0,
      bodyweightChange: 0,
      goal: data?.goal ?? "Strength",
      joined: data?.joined_at
        ? new Date(data.joined_at).toLocaleDateString(undefined, {
            month: "short", year: "numeric",
          })
        : "",
    }
  }, [user?.id], null, { cacheKey: "profile", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// derived stats (computed from workouts)
// ---------------------------------------------------------------------
export function useStats() {
  const { user } = useAuth()
  const today = useToday()
  const result = useAsync<Stats>(async () => {
    if (!user) return NO_STATS
    const thisWeekStart = startOfWeek(new Date())
    const lastWeekStart = addDays(thisWeekStart, -7)

    const responses = await Promise.all([
        supabase
          .from("workouts")
          .select("*", { count: "exact", head: true })
          .not("ended_at", "is", null),
        supabase
          .from("workouts")
          .select(`
            started_at, duration_min, ended_at,
            workout_exercises ( sets ( done ) )
          `)
          .gte("started_at", lastWeekStart.toISOString())
          .not("ended_at", "is", null),
        supabase
          .from("pr_history")
          .select("achieved_at")
          .gte("achieved_at", lastWeekStart.toISOString()),
        supabase
          .from("workouts")
          .select("started_at")
          .not("ended_at", "is", null)
          .order("started_at", { ascending: false })
          .limit(1000),
      ])
    // Without this a dropped request would save a streak of 0.
    for (const { error } of responses) if (error) throw error
    const [{ count: total }, { data: recent }, { data: prDates }, { data: allDates }] = responses

    const thisWeek = { workouts: 0, sets: 0, minutes: 0, prCount: 0 }
    const lastWeek = { workouts: 0, sets: 0, minutes: 0, prCount: 0 }
    for (const w of (recent ?? []) as any[]) {
      const d = new Date(w.started_at)
      const bucket = d >= thisWeekStart ? thisWeek : lastWeek
      bucket.workouts++
      bucket.minutes += w.duration_min ?? 0
      for (const we of w.workout_exercises ?? []) {
        for (const s of we.sets ?? []) {
          if (s.done) bucket.sets++
        }
      }
    }

    for (const pr of prDates ?? []) {
      if (!pr.achieved_at) continue
      const d = new Date(pr.achieved_at)
      const bucket = d >= thisWeekStart ? thisWeek : lastWeek
      bucket.prCount++
    }

    return {
      week: localDayKey(thisWeekStart),
      thisWeek,
      lastWeek,
      streak: weekStreak((allDates ?? []).map((w) => w.started_at)),
      totalWorkouts: total ?? 0,
    }
  }, [user?.id], NO_STATS, { cacheKey: "stats", userId: user?.id ?? null })
  return { ...result, data: React.useMemo(() => statsAsOf(result.data, today), [result.data, today]) }
}

// ---------------------------------------------------------------------
// history header aggregate (scales independent of total workout count)
// ---------------------------------------------------------------------
export function useHistoryStats() {
  const { user } = useAuth()
  const today = useToday()
  const result = useAsync<HistoryStats>(async () => {
    if (!user) return { monthCount: 0, avgHoursPerWeek: 0 }

    const monthStart = new Date()
    monthStart.setDate(1)
    monthStart.setHours(0, 0, 0, 0)

    const [monthRes, all] = await Promise.all([
      supabase
        .from("workouts")
        .select("*", { count: "exact", head: true })
        .gte("started_at", monthStart.toISOString())
        .not("ended_at", "is", null),
      fetchAllRows((from, to) =>
        supabase
          .from("workouts")
          .select("started_at, duration_min", { count: "exact" })
          .not("ended_at", "is", null)
          .order("started_at", { ascending: true })
          .range(from, to),
      ),
    ])

    if (monthRes.error) throw monthRes.error
    const monthCount = monthRes.count ?? 0
    let avgHoursPerWeek = 0
    if (all.length > 0) {
      const totalMinutes = all.reduce((a, w) => a + (w.duration_min ?? 0), 0)
      const earliest = new Date(all[0].started_at)
      const weeks = Math.max(1, (Date.now() - earliest.getTime()) / (7 * 86400000))
      avgHoursPerWeek = totalMinutes / weeks / 60
    }

    return { month: localMonthKey(monthStart), monthCount, avgHoursPerWeek }
  }, [user?.id], { monthCount: 0, avgHoursPerWeek: 0 }, {
    cacheKey: "historyStats", userId: user?.id ?? null,
  })
  return { ...result, data: historyStatsAsOf(result.data, today) }
}

// ---------------------------------------------------------------------
// derived charts
// ---------------------------------------------------------------------
export type DailyStat = { day: string; sets: number }

export function useWeeklyDailyStats() {
  const { user } = useAuth()
  return useAsync<DailyStat[]>(async () => {
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    const empty: DailyStat[] = days.map((d) => ({ day: d, sets: 0 }))
    if (!user) return empty
    const weekStart = startOfWeek(new Date())
    const { data, error } = await supabase
      .from("workouts")
      .select(`
        started_at,
        workout_exercises ( sets ( done ) )
      `)
      .gte("started_at", weekStart.toISOString())
      .not("ended_at", "is", null)
    if (error) throw error
    const out = empty.map((d) => ({ ...d }))
    for (const w of (data ?? []) as any[]) {
      const idx = (new Date(w.started_at).getDay() + 6) % 7
      for (const we of w.workout_exercises ?? []) {
        for (const s of we.sets ?? []) {
          if (!s.done) continue
          out[idx].sets += 1
        }
      }
    }
    return out
  }, [user?.id], [], { cacheKey: "weeklyDaily", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// exercises with training history (for progress picker)
// ---------------------------------------------------------------------
export type TrainedExercise = {
  id: string
  name: string
  muscle: MuscleGroup
  sessionCount: number
  lastTrained: string
}

export function useTrainedExercises() {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<TrainedExercise[]>(async () => {
    if (!user) return []
    // One completed set is enough to know the exercise was trained, so ask for
    // just that rather than every set ever logged.
    const [data, overrides] = await Promise.all([
      fetchAllRows((from, to) =>
        supabase
          .from("workout_exercises")
          .select(`
            exercise_id,
            workout_id,
            exercises ( id, name, muscle ),
            workouts!inner ( started_at, ended_at ),
            sets!inner ( id )
          `, { count: "exact" })
          .not("workouts.ended_at", "is", null)
          .eq("sets.done", true)
          .limit(1, { referencedTable: "sets" })
          .order("id")
          .range(from, to),
      ),
      getOverridesMap(user.id),
    ])

    const grouped = new Map<string, {
      name: string
      muscle: MuscleGroup
      workoutIds: Set<string>
      lastTrained: string
    }>()

    for (const we of data) {
      const ex = we.exercises
      if (!ex) continue
      const cur = grouped.get(ex.id) ?? {
        name: overrides.get(ex.id) ?? ex.name,
        muscle: ex.muscle as MuscleGroup,
        workoutIds: new Set<string>(),
        lastTrained: "",
      }
      cur.workoutIds.add(we.workout_id)
      const startedAt = we.workouts?.started_at
      if (startedAt && startedAt > cur.lastTrained) cur.lastTrained = startedAt
      grouped.set(ex.id, cur)
    }

    return Array.from(grouped.entries())
      .map(([id, v]) => ({
        id,
        name: v.name,
        muscle: v.muscle,
        sessionCount: v.workoutIds.size,
        lastTrained: v.lastTrained,
      }))
      .sort((a, b) => (b.lastTrained > a.lastTrained ? 1 : -1))
  }, [user?.id, epoch], [], { cacheKey: "trained", userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// per-exercise progression (one row per session)
// ---------------------------------------------------------------------
export type ProgressPoint = {
  workoutId: string
  date: string
  topWeight: number
  topReps: number
  est1RM: number
  totalSets: number
}

export function useExerciseProgress(exerciseId: string | null) {
  const { user } = useAuth()
  return useAsync<ProgressPoint[]>(async () => {
    if (!user || !exerciseId) return []
    const { data, error } = await supabase
      .from("workout_exercises")
      .select(`
        id,
        workouts!inner ( id, started_at, ended_at ),
        sets ( weight_kg, reps, done )
      `)
      .eq("exercise_id", exerciseId)
      .not("workouts.ended_at", "is", null)
    if (error) throw error

    const points: ProgressPoint[] = []
    for (const we of (data ?? []) as any[]) {
      const startedAt = we.workouts?.started_at as string | undefined
      const workoutId = we.workouts?.id as string | undefined
      if (!startedAt || !workoutId) continue
      let topWeight = 0
      let topReps = 0
      let topEst = 0
      let totalSets = 0
      for (const s of we.sets ?? []) {
        if (!s.done) continue
        const w = Number(s.weight_kg)
        const r = s.reps
        if (w <= 0 || r <= 0) continue
        totalSets += 1
        // Top set = heaviest weight, tie-break by reps.
        if (w > topWeight || (w === topWeight && r > topReps)) {
          topWeight = w
          topReps = r
        }
        // Est. 1RM = best estimated 1RM across any set in this session.
        const est = estimated1RM(w, r)
        if (est > topEst) topEst = est
      }
      if (totalSets === 0) continue
      points.push({
        workoutId,
        date: startedAt,
        topWeight,
        topReps,
        est1RM: Math.round(topEst),
        totalSets,
      })
    }
    points.sort((a, b) => (a.date > b.date ? 1 : -1))
    return points
  }, [user?.id, exerciseId], [], {
    cacheKey: `progress:${exerciseId ?? "_"}`, userId: user?.id ?? null,
  })
}

// ---------------------------------------------------------------------
// weekly muscle-group breakdown (sets per muscle)
// ---------------------------------------------------------------------
export type MuscleBreakdownRow = {
  muscle: MuscleGroup
  sets: number
}

export function useWeeklyMuscleBreakdown() {
  const { user } = useAuth()
  return useAsync<{ rows: MuscleBreakdownRow[]; totalSets: number }>(async () => {
    const empty = { rows: [], totalSets: 0 }
    if (!user) return empty
    const weekStart = startOfWeek(new Date())
    const { data, error } = await supabase
      .from("workouts")
      .select(`
        id,
        workout_exercises (
          exercises ( muscle ),
          sets ( done )
        )
      `)
      .gte("started_at", weekStart.toISOString())
      .not("ended_at", "is", null)
    if (error) throw error

    const byMuscle = new Map<MuscleGroup, number>()
    let totalSets = 0
    for (const w of (data ?? []) as any[]) {
      for (const we of w.workout_exercises ?? []) {
        const muscle = we.exercises?.muscle as MuscleGroup | undefined
        if (!muscle) continue
        for (const s of we.sets ?? []) {
          if (!s.done) continue
          byMuscle.set(muscle, (byMuscle.get(muscle) ?? 0) + 1)
          totalSets += 1
        }
      }
    }
    const rows: MuscleBreakdownRow[] = Array.from(byMuscle.entries())
      .map(([muscle, sets]) => ({ muscle, sets }))
      .sort((a, b) => b.sets - a.sets)
    return { rows, totalSets }
  }, [user?.id], { rows: [], totalSets: 0 }, {
    cacheKey: "weeklyMuscle", userId: user?.id ?? null,
  })
}

// ---------------------------------------------------------------------
// trends (period-filtered analytical data)
// ---------------------------------------------------------------------
export type TrendsWeek = {
  weekStart: string
  label: string
  tooltipLabel: string
  sets: number
  sessions: number
  minutes: number
  byMuscle: Partial<Record<MuscleGroup, number>>
}

export type TrendsMuscleRow = {
  muscle: MuscleGroup
  avgSetsPerWeek: number
  totalSets: number
}

export type TrendsData = {
  summary: {
    sessions: number
    sets: number
    prCount: number
    totalMinutes: number
    avgSessionMinutes: number
    avgSessionsPerWeek: number
    weeksInPeriod: number
  }
  weekly: TrendsWeek[]
  muscleAvg: TrendsMuscleRow[]
  topMuscles: MuscleGroup[]
  prs: PR[]
  bucket: "day" | "week" | "month"
}

async function fetchFirstWorkoutDate(): Promise<Date | null> {
  const { data, error } = await supabase
    .from("workouts")
    .select("started_at")
    .not("ended_at", "is", null)
    .order("started_at", { ascending: true })
    .limit(1)
  if (error) throw error
  return data?.[0] ? new Date(data[0].started_at) : null
}

export function useTrends(period: TrendsPeriod) {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  const today = useToday()
  // These two start over on a set date, so last week's or last year's saved
  // numbers must not stand in for the new one's.
  const cacheKey = period === "1W" || period === "YTD"
    ? `trends:${period}:${localDayKey(periodStart(period, today))}`
    : `trends:${period}`
  return useAsync<TrendsData>(async () => {
    const empty: TrendsData = {
      summary: { sessions: 0, sets: 0, prCount: 0, totalMinutes: 0, avgSessionMinutes: 0, avgSessionsPerWeek: 0, weeksInPeriod: 0 },
      weekly: [],
      muscleAvg: [],
      topMuscles: [],
      prs: [],
      bucket: "week",
    }
    if (!user) return empty

    const firstWorkoutDate = period === "1W" ? null : fetchFirstWorkoutDate()
    const startDate = period === "ALL"
      ? (await firstWorkoutDate) ?? periodStart("3M")
      : periodStart(period)

    const [
      firstWorkout,
      workouts,
      prData,
      overrides,
    ] = await Promise.all([
      firstWorkoutDate,
      fetchAllRows((from, to) =>
        supabase
          .from("workouts")
          .select(`
            id, started_at, duration_min,
            workout_exercises (
              exercises ( muscle ),
              sets ( done )
            )
          `, { count: "exact" })
          .gte("started_at", startDate.toISOString())
          .not("ended_at", "is", null)
          .order("started_at", { ascending: true })
          .range(from, to),
      ),
      fetchAllRows((from, to) =>
        supabase
          .from("pr_history")
          .select("exercise_id, weight_kg, reps, estimated_1rm, achieved_at, exercises(name)", { count: "exact" })
          .gte("achieved_at", startDate.toISOString())
          .order("achieved_at", { ascending: false })
          .order("exercise_id")
          .range(from, to),
      ),
      getOverridesMap(user.id),
    ])

    const byMuscle = new Map<MuscleGroup, number>()
    let totalSets = 0
    let totalSessions = 0
    let totalMinutes = 0

    const weekStartFirst = startOfWeek(startDate)
    const weekStartNow = startOfWeek(new Date())
    let weekCount = 0
    const wc = new Date(weekStartFirst)
    while (wc <= weekStartNow) {
      weekCount++
      wc.setDate(wc.getDate() + 7)
    }
    const useDaily = period === "1W"
    const useMonthly = !useDaily && weekCount > 26

    type Bucket = {
      sets: number
      sessions: number
      minutes: number
      start: Date
      label: string
      byMuscle: Map<MuscleGroup, number>
    }
    const buckets = new Map<string, Bucket>()

    const makeKey = (d: Date) => {
      if (useDaily) return localDayKey(startOfDay(d))
      return useMonthly ? localMonthKey(startOfMonth(d))
                        : localDayKey(startOfWeek(d))
    }
    const makeLabel = (d: Date) => {
      if (useDaily) return d.toLocaleDateString(undefined, { weekday: "short" })
      return useMonthly
        ? d.toLocaleDateString(undefined, { month: "short", year: "2-digit" })
        : d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
    }
    const makeStart = (d: Date) => {
      if (useDaily) return startOfDay(d)
      return useMonthly ? startOfMonth(d) : startOfWeek(d)
    }

    const cursor = makeStart(startDate)
    const end = useDaily
      ? (() => { const s = new Date(weekStartNow); s.setDate(s.getDate() + 6); return s })()
      : useMonthly ? startOfMonth(new Date()) : weekStartNow
    while (cursor <= end) {
      const key = makeKey(cursor)
      buckets.set(key, {
        sets: 0,
        sessions: 0,
        minutes: 0,
        start: new Date(cursor),
        label: makeLabel(cursor),
        byMuscle: new Map(),
      })
      if (useDaily) cursor.setDate(cursor.getDate() + 1)
      else if (useMonthly) cursor.setMonth(cursor.getMonth() + 1)
      else cursor.setDate(cursor.getDate() + 7)
    }

    for (const w of (workouts ?? []) as any[]) {
      const d = new Date(w.started_at)
      const key = makeKey(d)
      const b = buckets.get(key)
      totalSessions += 1
      const mins = w.duration_min ?? 0
      totalMinutes += mins
      if (b) { b.sessions += 1; b.minutes += mins }
      for (const we of w.workout_exercises ?? []) {
        const muscle = we.exercises?.muscle as MuscleGroup | undefined
        for (const s of we.sets ?? []) {
          if (!s.done) continue
          totalSets += 1
          if (b) b.sets += 1
          if (muscle) {
            byMuscle.set(muscle, (byMuscle.get(muscle) ?? 0) + 1)
            if (b) b.byMuscle.set(muscle, (b.byMuscle.get(muscle) ?? 0) + 1)
          }
        }
      }
    }

    const weekly: TrendsWeek[] = Array.from(buckets.values())
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .map((b) => {
        let tooltipLabel: string
        if (useDaily) {
          tooltipLabel = b.start.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })
        } else if (useMonthly) {
          tooltipLabel = b.start.toLocaleDateString(undefined, { month: "long", year: "numeric" })
        } else {
          const endOfWeek = new Date(b.start)
          endOfWeek.setDate(endOfWeek.getDate() + 6)
          tooltipLabel = `${b.start.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${endOfWeek.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
        }
        return {
          weekStart: b.start.toISOString(),
          label: b.label,
          tooltipLabel,
          sets: b.sets,
          sessions: b.sessions,
          minutes: b.minutes,
          byMuscle: Object.fromEntries(b.byMuscle) as Partial<Record<MuscleGroup, number>>,
        }
      })

    if (!useMonthly && !useDaily) {
      if (weekly.length >= 1) weekly[weekly.length - 1].label = "This wk"
      if (weekly.length >= 2) weekly[weekly.length - 2].label = "Last wk"
    }

    const weeksInPeriod = weeksCovered(startDate, firstWorkout)
    const avgSessionsPerWeek = totalSessions / weeksInPeriod
    const avgSessionMinutes = totalSessions > 0 ? totalMinutes / totalSessions : 0

    const muscleAvg: TrendsMuscleRow[] = Array.from(byMuscle.entries())
      .map(([muscle, sets]) => ({
        muscle,
        avgSetsPerWeek: sets / weeksInPeriod,
        totalSets: sets,
      }))
      .sort((a, b) => b.avgSetsPerWeek - a.avgSetsPerWeek)

    const topMuscles = muscleAvg.slice(0, 6).map((m) => m.muscle)

    const prs: PR[] = prData.map((r: any) => ({
      exerciseId: r.exercise_id,
      exerciseName: overrides.get(r.exercise_id) ?? r.exercises?.name ?? "",
      weight: Number(r.weight_kg),
      reps: r.reps,
      date: r.achieved_at,
      estimated1RM: Math.round(Number(r.estimated_1rm)),
    }))

    return {
      summary: {
        sessions: totalSessions,
        sets: totalSets,
        prCount: prs.length,
        totalMinutes,
        avgSessionMinutes,
        avgSessionsPerWeek,
        weeksInPeriod,
      },
      weekly,
      muscleAvg,
      topMuscles,
      prs,
      bucket: useDaily ? "day" : useMonthly ? "month" : "week",
    }
  }, [user?.id, cacheKey, epoch], {
    summary: { sessions: 0, sets: 0, prCount: 0, totalMinutes: 0, avgSessionMinutes: 0, avgSessionsPerWeek: 0, weeksInPeriod: 0 },
    weekly: [],
    muscleAvg: [],
    topMuscles: [],
    prs: [],
    bucket: "week",
  }, { cacheKey, userId: user?.id ?? null })
}

// ---------------------------------------------------------------------
// mutations
//
// Each mutation that needs to work offline routes through runMutation, which
// either calls Supabase directly (online) or persists the payload to the
// mutation queue for replay on reconnect (offline / network error). Inserts
// generate their own UUIDs so optimistic UI state and the eventual server
// row share a single, stable id.
// ---------------------------------------------------------------------
// --------------------------------------------------------------------------
// Helpers that mutate the "active" workout cache. The cache key is shared
// across users on the device but cleared on sign-out / user switch, so we
// don't bother passing the user id at the call site — callers retrieve it
// from auth context as needed and pass it through patchCache.
// --------------------------------------------------------------------------
function patchActiveWorkout(
  userId: string | null,
  patch: (w: Workout) => Workout | null,
) {
  return patchCache<Workout | null>(userId, "active", (prev) => {
    if (!prev) return prev ?? null
    return patch(prev)
  })
}

function patchSetInActive(
  userId: string | null,
  setId: string,
  patch: (s: SetEntry) => SetEntry,
) {
  return patchActiveWorkout(userId, (w) => ({
    ...w,
    exercises: w.exercises.map((e) => ({
      ...e,
      sets: e.sets.map((s) => (s.id === setId ? patch(s) : s)),
    })),
  }))
}

// Apply a transform to a specific workout across every cache that might
// contain it: the active session, the by-id detail cache, and every
// weekly:* / recent:* list cache currently in memory. Returning `null`
// from the transform removes the workout from the list caches and clears
// the active/by-id caches. Used by mutations that affect finished workouts
// (discardWorkout, updateWorkoutTitle), which would otherwise leave the
// History list and detail sheet showing stale data offline — the old
// optimistic patch only updated the "active" cache, which never holds a
// finished workout.
async function patchWorkoutInAllCaches(
  userId: string | null,
  workoutId: string,
  transform: (w: Workout) => Workout | null,
): Promise<void> {
  await patchCache<Workout | null>(userId, "active", (prev) => {
    if (!prev || prev.id !== workoutId) return prev ?? null
    return transform(prev) ?? null
  })
  await patchCache<Workout | null>(userId, `workout:${workoutId}`, (prev) => {
    if (!prev) return null
    return transform(prev) ?? null
  })
  for (const key of Array.from(memCache.keys())) {
    if (!key.startsWith("weekly:") && !key.startsWith("recent:")) continue
    const list = memCache.get(key)
    if (!Array.isArray(list)) continue
    if (!(list as Workout[]).some((w) => w.id === workoutId)) continue
    await patchCache<Workout[]>(userId, key, (prev) => {
      if (!prev) return []
      const out: Workout[] = []
      for (const w of prev) {
        if (w.id === workoutId) {
          const tw = transform(w)
          if (tw) out.push(tw)
        } else {
          out.push(w)
        }
      }
      return out
    })
  }
}

// Best-effort: many mutation entry points don't have direct access to the
// current user id without going through useAuth (which is a React hook). For
// helpers called from non-hook code, we extract the user from the session
// the supabase client already holds, so the cache patch lands under the
// correct namespace even when the call site doesn't pass it explicitly.
async function activeUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user.id ?? null
}

// Snapshot of the current "active" workout cache (mem, falling back to IDB).
// Captured before an optimistic patch so it can be restored verbatim if the
// mutation is rejected — patchActiveWorkout builds new objects immutably, so
// this reference stays pinned to the pre-patch state.
async function readActive(userId: string | null): Promise<Workout | null> {
  return (
    (memCache.get("active") as Workout | null | undefined) ??
    (await readCache<Workout | null>(userId, "active")) ??
    null
  )
}

export async function toggleSetDone(setId: string, done: boolean) {
  const userId = await activeUserId()
  const before = await readActive(userId)
  await patchSetInActive(userId, setId, (s) => ({ ...s, done }))
  try {
    await runMutation("toggleSetDone", { setId, done })
  } catch (e) {
    // Restore the pre-toggle cache so a rejected write doesn't leave the
    // "active" cache (and, via finishWorkout's snapshot, History) showing a
    // done state the server never accepted.
    await patchCache<Workout | null>(userId, "active", () => before)
    throw e
  }
}

export async function addSet(
  workoutExerciseId: string,
  prev: { weight: number; reps: number; rest?: number } | null,
  setNumber: number,
): Promise<SetEntry> {
  const newSet: SetEntry = {
    id: crypto.randomUUID(),
    setNumber,
    weight: prev?.weight ?? 0,
    reps: prev?.reps ?? 8,
    rest: prev?.rest,
    done: false,
  }
  await insertSet(workoutExerciseId, newSet)
  return newSet
}

// Also puts back a deleted set, ticked state and all.
export async function insertSet(workoutExerciseId: string, set: SetEntry) {
  const userId = await activeUserId()
  await patchActiveWorkout(userId, (w) => ({
    ...w, exercises: withSet(w.exercises, workoutExerciseId, set),
  }))
  try {
    await runMutation("addSet", {
      id: set.id,
      workoutExerciseId,
      setNumber: set.setNumber,
      weight: set.weight,
      reps: set.reps,
      rest: set.rest ?? null,
      done: set.done,
    })
  } catch (e) {
    // Roll back the optimistic patch so a rejected insert (e.g. a constraint
    // violation) doesn't leave a phantom set in the mem+IDB cache that would
    // resurface as the source of truth on the next tab remount.
    await patchActiveWorkout(userId, (w) => ({
      ...w, exercises: withoutSet(w.exercises, set.id),
    }))
    throw e
  }
}

export function withSet(logs: ExerciseLog[], logId: string, set: SetEntry): ExerciseLog[] {
  return logs.map((e) => e.id !== logId || e.sets.some((s) => s.id === set.id) ? e : {
    ...e, sets: [...e.sets, set].sort((a, b) => a.setNumber - b.setNumber),
  })
}

export function withoutSet(logs: ExerciseLog[], setId: string): ExerciseLog[] {
  return logs.map((e) => ({ ...e, sets: e.sets.filter((s) => s.id !== setId) }))
}

export async function finishWorkout(
  workoutId: string,
  durationMin: number,
  opts: { endedAt?: string; onlyIfOpen?: boolean } = {},
) {
  const userId = await activeUserId()

  // Snapshot the active workout's full state BEFORE we clear "active". We
  // need its exercises/sets to populate the weekly + recent caches so the
  // finished session shows up in History (filters by durationMin > 0) the
  // moment we tap "Finish" — without waiting for a server refetch that
  // (a) doesn't run while offline and (b) can race the queue drain on
  // reconnect, returning a pre-finish snapshot that overwrites the patch.
  const activeBefore =
    (memCache.get("active") as Workout | null | undefined) ??
    (await readCache<Workout | null>(userId, "active")) ??
    null

  await patchCache<Workout | null>(userId, "active", (prev) =>
    prev?.id === workoutId ? null : prev ?? null,
  )

  if (activeBefore && activeBefore.id === workoutId) {
    const finished: Workout = { ...activeBefore, durationMin }
    const weekStartIso = startOfWeek(new Date(activeBefore.date)).toISOString()

    await patchCache<Workout[]>(userId, `weekly:${weekStartIso}`, (prev) => {
      const list = prev ?? []
      const idx = list.findIndex((w) => w.id === workoutId)
      if (idx >= 0) {
        const copy = list.slice()
        copy[idx] = finished
        return copy
      }
      return [finished, ...list]
    })

    await patchCache<Workout[]>(userId, "recent:20", (prev) => {
      const list = prev ?? []
      const idx = list.findIndex((w) => w.id === workoutId)
      if (idx >= 0) {
        const copy = list.slice()
        copy[idx] = finished
        return copy
      }
      return [finished, ...list].slice(0, 20)
    })

    // Populate the by-id cache that WorkoutDetailSheet reads from. Without
    // this, tapping the workout in History mounts useWorkout(id) with no
    // memHit, the fetcher returns null (server hasn't gotten the queued
    // finish row yet, or we're offline), and the sheet renders its
    // loading-or-empty placeholder forever.
    await patchCache<Workout | null>(
      userId,
      `workout:${workoutId}`,
      () => finished,
    )
  }

  await runMutation("finishWorkout", {
    workoutId,
    durationMin,
    endedAt: opts.endedAt ?? new Date().toISOString(),
    onlyIfOpen: opts.onlyIfOpen ?? false,
  })

  // The workout is saved by now, so this failing mustn't look like it wasn't.
  if (activeBefore?.id === workoutId) {
    await rememberTargets(userId, activeBefore)
      .catch((e) => console.error("Couldn't update the routine's targets", e))
  }
}

// Next time the routine starts with the sets and reps done this time. Only the
// numbers are sent, so a routine edited on another device keeps its exercises.
async function rememberTargets(userId: string | null, workout: Workout) {
  const { routineId } = workout
  if (!routineId) return
  const routines = (memCache.get("routines") as Routine[] | undefined)
    ?? await readCache<Routine[]>(userId, "routines")
    ?? []
  const current = routines.find((r) => r.id === routineId)?.exercises ?? []
  const targets = targetsFrom(workout.exercises).filter((t) => current.some((e) =>
    e.exerciseId === t.exerciseId && (e.sets !== t.sets || e.targetReps !== t.targetReps)))
  if (targets.length === 0) return
  const byExercise = new Map(targets.map((t) => [t.exerciseId, t]))
  await patchCache<Routine[]>(userId, "routines", (prev) => (prev ?? []).map((r) =>
    r.id === routineId
      ? { ...r, exercises: r.exercises.map((e) => byExercise.get(e.exerciseId) ?? e) }
      : r))
  await runMutation("updateRoutineTargets", { routineId, targets })
}

const autoClosing = new Map<string, Promise<Workout | null>>()

// Save a session that has run past the limit, stamped as ending at the limit
// itself rather than whenever the app happened to notice — a session forgotten
// overnight should read 2h, not 14h. Resolves to the workout that was closed,
// or null if it turned out to be finished or deleted on another device.
export function autoCloseWorkout(workout: Workout): Promise<Workout | null> {
  const running = autoClosing.get(workout.id)
  if (running) return running
  const promise = closeAtLimit(workout).finally(() => autoClosing.delete(workout.id))
  autoClosing.set(workout.id, promise)
  return promise
}

async function closeAtLimit(workout: Workout): Promise<Workout | null> {
  const userId = await activeUserId()
  // This device's copy may be stale, so ask the server first. Flush queued
  // writes before asking — they may include this very workout's start or finish.
  if (isOnline()) await drainQueue()
  if (isOnline() && (await getQueueLength()) === 0) {
    const { data, error } = await supabase
      .from("workouts")
      .select("id, ended_at")
      .eq("id", workout.id)
      .maybeSingle()
    if (!error && (!data || data.ended_at !== null)) {
      await patchActiveWorkout(userId, (w) => (w.id === workout.id ? null : w))
      pulseRevalidation()
      return null
    }
  }
  const latest = await readActive(userId)
  const closing = latest?.id === workout.id ? latest : workout
  await finishWorkout(workout.id, MAX_SESSION_MIN, {
    endedAt: new Date(sessionDeadline(workout.date)).toISOString(),
    onlyIfOpen: true,
  })
  // Home and Stats totals were read before this session counted.
  pulseRevalidation()
  return { ...closing, durationMin: MAX_SESSION_MIN }
}

export async function startEmptyWorkout(userId: string, title = "Quick session") {
  // Guard against creating a second active workout while one is already
  // in flight (online or queued). Reading from cache is cheap and matches
  // the server's UNIQUE(user_id) WHERE ended_at IS NULL constraint.
  const existingActive = (memCache.get("active") as Workout | null | undefined)
    ?? await readCache<Workout | null>(userId, "active")
  if (existingActive) {
    throw new Error("You already have an active workout. Finish or discard it first.")
  }

  const id = crypto.randomUUID()
  const startedAt = new Date().toISOString()
  const synthetic: Workout = {
    id,
    title,
    date: startedAt,
    durationMin: 0,
    exercises: [],
  }
  await patchCache<Workout | null>(userId, "active", () => synthetic)
  try {
    await runMutation("startEmptyWorkout", { id, userId, title, startedAt })
  } catch (e) {
    throw await undoFailedStart(userId, id, e)
  }
  return id
}

// The server refused the new workout, so take the optimistic one back down —
// otherwise the user logs a whole session into a row that doesn't exist. The
// usual cause is a session already open on another device (one open workout
// per user is enforced by a unique index); refetching brings that one up.
async function undoFailedStart(userId: string, workoutId: string, cause: unknown): Promise<Error> {
  await patchCache<Workout | null>(userId, "active", (prev) =>
    prev?.id === workoutId ? null : prev ?? null,
  )
  pulseRevalidation()
  const { code, message } = cause as { code?: string; message?: string }
  return new Error(
    code === "23505"
      ? "You already have an active workout on another device. Finish or discard it first."
      : message ?? "Couldn't start the workout. Please try again.",
  )
}

export async function startWorkoutFromRoutine(routineId: string, userId: string) {
  const existingActive = (memCache.get("active") as Workout | null | undefined)
    ?? await readCache<Workout | null>(userId, "active")
  if (existingActive) {
    throw new Error("You already have an active workout. Finish or discard it first.")
  }

  const routines = (memCache.get("routines") as Routine[] | undefined)
    ?? await readCache<Routine[]>(userId, "routines")
    ?? []
  const routine = routines.find((r) => r.id === routineId)
  if (!routine) {
    throw new Error("Routine not found locally. Open the app while online to sync first.")
  }
  // Prefill from last session, baked into the payload so replay is
  // deterministic. getLastByExercise hits the server when online (and
  // refreshes the cache) but falls back to whatever's already cached when
  // offline — so a routine started offline still gets sensible weight/reps
  // values as long as the user has trained those exercises before with the
  // app online.
  const workoutId = crypto.randomUUID()
  const startedAt = new Date().toISOString()
  const exerciseIds = routine.exercises.map((re) => re.exerciseId)
  const [lastByExercise, bestByExercise, exerciseFor] = await Promise.all([
    getLastByExercise(userId, exerciseIds, workoutId),
    getBestByExercise(userId, exerciseIds, workoutId, startedAt),
    resolveExercises(userId, exerciseIds),
  ])

  type WeRow = {
    workoutExerciseId: string
    exerciseId: string
    position: number
    sets: Array<{
      id: string
      setNumber: number
      weight: number
      reps: number
      rest: number | null
    }>
  }
  const weRows: WeRow[] = routine.exercises.map((re, i) => {
    const workoutExerciseId = crypto.randomUUID()
    const last = lastByExercise.get(re.exerciseId)
    const targetReps = Number(re.targetReps.match(/\d+/)?.[0] ?? 0)
    const sets = Array.from({ length: re.sets }, (_, j) => {
      const setNumber = j + 1
      const prefill = pickPrefillFor(setNumber, last)
      return {
        id: crypto.randomUUID(),
        setNumber,
        weight: prefill.weight,
        reps: last?.length ? prefill.reps : targetReps,
        rest: prefill.rest,
      }
    })
    return { workoutExerciseId, exerciseId: re.exerciseId, position: i + 1, sets }
  })

  const syntheticExercises: ExerciseLog[] = weRows.map((we) => ({
    id: we.workoutExerciseId,
    position: we.position,
    exercise: exerciseFor(we.exerciseId),
    sets: we.sets.map((s) => ({
      id: s.id,
      setNumber: s.setNumber,
      weight: s.weight,
      reps: s.reps,
      rest: s.rest ?? undefined,
      done: false,
    })),
  }))
  const synthetic: Workout = {
    id: workoutId,
    title: routine.name,
    date: startedAt,
    durationMin: 0,
    exercises: syntheticExercises,
    routineId,
  }
  await patchCache(userId, historyKey(workoutId), () =>
    toHistory(exerciseIds, lastByExercise, bestByExercise))
  await patchCache<Workout | null>(userId, "active", () => synthetic)
  try {
    await runMutation("startWorkoutFromRoutine", {
      workoutId,
      userId,
      routineId,
      title: routine.name,
      startedAt,
      workoutExercises: weRows,
    })
  } catch (e) {
    throw await undoFailedStart(userId, workoutId, e)
  }
  return workoutId
}

export async function signOut() {
  await supabase.auth.signOut()
}

export async function clearMyData(userId: string) {
  // Order doesn't matter for correctness — each row is deleted by user_id and
  // FK cascades clean up dependents (workout_exercises/sets, routine_exercises).
  // Profile row is intentionally preserved.
  const tables: Array<"workouts" | "routines" | "exercises" | "exercise_overrides"> = [
    "workouts", "routines", "exercises", "exercise_overrides",
  ]
  for (const t of tables) {
    const { error } = await supabase.from(t).delete().eq("user_id", userId)
    if (error) throw error
  }
  // Wipe local mirror so the cached lists/active workout don't briefly
  // reappear on the next launch before revalidation kicks in.
  clearMemoryCache()
  await dropUserCache(userId)
  invalidateOverrides()
}

// ---------------------------------------------------------------------
// set mutations
// ---------------------------------------------------------------------
export type SetValues = { weight: number; reps: number; rest: number | null }
// Positions are unique within a workout and checked row by row, so swapping two
// would clash. Everything moves past the highest one in use instead.
export function withOrder(logs: ExerciseLog[], ids: string[]): ExerciseLog[] {
  const top = Math.max(0, ...logs.map((l) => l.position))
  const rank = (l: ExerciseLog) => (ids.includes(l.id) ? ids.indexOf(l.id) : ids.length)
  return [...logs]
    .sort((a, b) => rank(a) - rank(b))
    .map((l, i) => ({ ...l, position: top + 1 + i }))
}

// Exercises that weren't in the workout keep their place in the routine.
export function withRoutineOrder(exercises: Routine["exercises"], exerciseIds: string[]) {
  const moved = exerciseIds.flatMap((id) => exercises.find((e) => e.exerciseId === id) ?? [])
  let next = 0
  return exercises.map((e) => (exerciseIds.includes(e.exerciseId) ? moved[next++] : e))
}

export async function reorderExercises(workoutId: string, ordered: ExerciseLog[]) {
  const userId = await activeUserId()
  const before = await readActive(userId)
  const positions = new Map(ordered.map((l) => [l.id, l.position]))
  await patchActiveWorkout(userId, (w) => w.id === workoutId ? {
    ...w,
    exercises: w.exercises
      .map((e) => ({ ...e, position: positions.get(e.id) ?? e.position }))
      .sort((a, b) => a.position - b.position),
  } : w)
  try {
    await runMutation("reorderExercises", {
      rows: ordered.map((l) => ({
        id: l.id, workout_id: workoutId, exercise_id: l.exercise.id, position: l.position,
      })),
    })
  } catch (e) {
    await patchCache<Workout | null>(userId, "active", () => before)
    throw e
  }
}

export type SetUpdate = { ids: string[]; patch: Partial<SetValues> & { done?: boolean } }

export function withSetUpdates(logs: ExerciseLog[], updates: SetUpdate[]): ExerciseLog[] {
  return logs.map((e) => ({
    ...e,
    sets: e.sets.map((s) => updates.reduce((set, { ids, patch }) => ids.includes(s.id) ? {
      ...set,
      weight: patch.weight ?? set.weight,
      reps: patch.reps ?? set.reps,
      rest: patch.rest === undefined ? set.rest : (patch.rest ?? undefined),
      done: patch.done ?? set.done,
    } : set, s)),
  }))
}

export async function updateSets(updates: SetUpdate[]) {
  const userId = await activeUserId()
  const before = await readActive(userId)
  await patchActiveWorkout(userId, (w) => ({ ...w, exercises: withSetUpdates(w.exercises, updates) }))
  try {
    await runMutation("updateSets", {
      updates: updates.map(({ ids, patch }) => ({
        ids,
        patch: {
          ...(patch.weight !== undefined && { weight_kg: patch.weight }),
          ...(patch.reps !== undefined && { reps: patch.reps }),
          ...(patch.rest !== undefined && { rest_seconds: patch.rest }),
          ...(patch.done !== undefined && { done: patch.done }),
        },
      })),
    })
  } catch (e) {
    await patchCache<Workout | null>(userId, "active", () => before)
    throw e
  }
}

export async function deleteSet(setId: string) {
  const userId = await activeUserId()
  const before = await readActive(userId)
  await patchActiveWorkout(userId, (w) => ({ ...w, exercises: withoutSet(w.exercises, setId) }))
  try {
    await runMutation("deleteSet", { setId })
  } catch (e) {
    await patchCache<Workout | null>(userId, "active", () => before)
    throw e
  }
}

// ---------------------------------------------------------------------
// workout-exercise mutations
// ---------------------------------------------------------------------
export async function addExerciseToWorkout(
  workoutId: string,
  exerciseId: string,
  position: number,
): Promise<{ workoutExerciseId: string; sets: SetEntry[] }> {
  const workoutExerciseId = crypto.randomUUID()

  const userId = await activeUserId()
  // Prefill via the cached wrapper: server-fresh when online, falls back to
  // cached last-session values when offline. Empty map → zero prefill.
  const [lastByExercise, bestByExercise, exerciseFor] = await Promise.all([
    getLastByExercise(userId, [exerciseId], workoutId),
    getBestByExercise(userId, [exerciseId], workoutId, (await readActive(userId))?.date ?? ""),
    resolveExercises(userId, [exerciseId]),
  ])
  await patchCache<HistoryRecord>(userId, historyKey(workoutId), (prev) => ({
    ...prev, ...toHistory([exerciseId], lastByExercise, bestByExercise),
  }))
  const last = lastByExercise.get(exerciseId)
  const exercise = exerciseFor(exerciseId)
  // As many sets as last time, or one to start from if it's new.
  const sets = Array.from({ length: Math.max(1, last?.length ?? 0) }, (_, i): SetEntry => {
    const { weight, reps, rest } = pickPrefillFor(i + 1, last)
    return { id: crypto.randomUUID(), setNumber: i + 1, weight, reps, rest: rest ?? undefined, done: false }
  })
  await patchActiveWorkout(userId, (w) =>
    w.id === workoutId
      ? {
          ...w,
          exercises: [
            ...w.exercises,
            { id: workoutExerciseId, position, exercise, sets },
          ],
        }
      : w,
  )

  try {
    await runMutation("addExerciseToWorkout", {
      workoutId,
      workoutExerciseId,
      exerciseId,
      position,
      sets: sets.map(({ id, setNumber, weight, reps, rest }) => ({
        id, setNumber, weight, reps, rest: rest ?? null,
      })),
    })
  } catch (e) {
    // Roll back the optimistic append so a rejected insert (e.g. a
    // UNIQUE(workout_id, position) violation) doesn't strand a phantom
    // exercise — and its un-insertable sets — in the mem+IDB cache.
    await patchActiveWorkout(userId, (w) =>
      w.id === workoutId
        ? { ...w, exercises: w.exercises.filter((ex) => ex.id !== workoutExerciseId) }
        : w,
    )
    throw e
  }
  return { workoutExerciseId, sets }
}

export async function removeExerciseFromWorkout(workoutExerciseId: string) {
  const userId = await activeUserId()
  const before = await readActive(userId)
  await patchActiveWorkout(userId, (w) => ({
    ...w,
    exercises: w.exercises.filter((e) => e.id !== workoutExerciseId),
  }))
  try {
    await runMutation("removeExerciseFromWorkout", { workoutExerciseId })
  } catch (e) {
    await patchCache<Workout | null>(userId, "active", () => before)
    throw e
  }
}

export async function discardWorkout(workoutId: string) {
  const userId = await activeUserId()
  await patchWorkoutInAllCaches(userId, workoutId, () => null)
  await runMutation("discardWorkout", { workoutId })
}

export async function updateWorkoutTitle(workoutId: string, title: string) {
  const trimmed = title.trim()
  if (!trimmed) throw new Error("Title required")
  const userId = await activeUserId()
  await patchWorkoutInAllCaches(userId, workoutId, (w) => ({ ...w, title: trimmed }))
  await runMutation("updateWorkoutTitle", { workoutId, title: trimmed })
}

// ---------------------------------------------------------------------
// exercise mutations
// ---------------------------------------------------------------------
export async function createExercise(
  userId: string,
  draft: { name: string; muscle: MuscleGroup; equipment: Exercise["equipment"] }
): Promise<Exercise> {
  const id = crypto.randomUUID()
  const name = draft.name.trim()
  const exercise: Exercise = {
    id, name, muscle: draft.muscle, equipment: draft.equipment, userId,
  }
  // Optimistically insert into the exercises cache so it appears in the
  // picker / list immediately, even while offline.
  await patchCache<Exercise[]>(userId, "exercises", (prev) => {
    const list = prev ?? []
    return [...list, exercise].sort((a, b) => a.name.localeCompare(b.name))
  })
  await runMutation("createExercise", {
    id, userId, name, muscle: draft.muscle, equipment: draft.equipment,
  })
  return exercise
}

export async function deleteExercise(exerciseId: string) {
  const userId = await activeUserId()
  const before = await readExercises(userId)
  await patchCache<Exercise[]>(userId, "exercises", (prev) =>
    (prev ?? []).filter((e) => e.id !== exerciseId),
  )
  try {
    await runMutation("deleteExercise", { exerciseId })
  } catch (e) {
    // Commonly refused because a workout or routine still uses it.
    if (before) await patchCache<Exercise[]>(userId, "exercises", () => before)
    throw e
  }
}

export async function renameExercise(
  exercise: { id: string; userId: string | null },
  userId: string,
  name: string,
) {
  const trimmed = name.trim()
  await patchActiveWorkout(userId, (w) => ({
    ...w,
    exercises: w.exercises.map((e) =>
      e.exercise.id === exercise.id ? { ...e, exercise: { ...e.exercise, name: trimmed } } : e,
    ),
  }))
  if (exercise.userId === null) {
    // Stock exercise — name override lives in a separate table. Update the
    // in-memory override map so the new name shows up immediately, even
    // before the queue drains. invalidateOverrides() below clears the cache
    // but the writeCache call from patchCache replaces it.
    if (overridesCache?.userId === userId) {
      overridesCache.map.set(exercise.id, trimmed)
    }
    // Also reflect in the exercises cache so list rendering picks it up.
    await patchCache<Exercise[]>(userId, "exercises", (prev) =>
      (prev ?? []).map((e) => e.id === exercise.id ? { ...e, name: trimmed } : e),
    )
    await runMutation("renameExerciseOverride", {
      userId,
      exerciseId: exercise.id,
      name: trimmed,
    })
  } else {
    await patchCache<Exercise[]>(userId, "exercises", (prev) =>
      (prev ?? []).map((e) => e.id === exercise.id ? { ...e, name: trimmed } : e),
    )
    await runMutation("renameExerciseOwn", {
      exerciseId: exercise.id,
      name: trimmed,
    })
  }
  invalidateOverrides()
}

// ---------------------------------------------------------------------
// routine mutations
// ---------------------------------------------------------------------
export type RoutineDraft = {
  name: string
  description?: string
  schedule?: string
  color: string
  exercises: { exerciseId: string; sets: number; targetReps: string }[]
}

export async function createRoutine(userId: string, draft: RoutineDraft) {
  const id = crypto.randomUUID()
  // Derive position from the locally cached routines list so we don't need a
  // server round-trip — when the queue drains, the executor inserts with
  // this exact position. The server's UNIQUE(user_id, position) constraint
  // is honored as long as no other client is concurrently creating routines.
  const cached = (memCache.get("routines") as Routine[] | undefined)
    ?? await readCache<Routine[]>(userId, "routines")
    ?? []
  // max(position)+1, NOT length+1 — deleting a non-last routine leaves a gap
  // below the max, so length+1 would collide with the surviving top routine
  // and trip UNIQUE(user_id, position).
  const position = cached.reduce((m, r) => Math.max(m, r.position ?? 0), 0) + 1

  const newRoutine: Routine = {
    id,
    name: draft.name,
    description: draft.description ?? "",
    schedule: draft.schedule ?? "",
    color: draft.color,
    position,
    exercises: draft.exercises.map((re) => ({
      exerciseId: re.exerciseId,
      sets: re.sets,
      targetReps: re.targetReps,
    })),
  }
  await patchCache<Routine[]>(userId, "routines", (prev) => [...(prev ?? []), newRoutine])

  await runMutation("createRoutine", {
    id,
    userId,
    name: draft.name,
    description: draft.description ?? null,
    schedule: draft.schedule ?? null,
    color: draft.color,
    position,
    exercises: draft.exercises.map((re, i) => ({
      routine_id: id,
      exercise_id: re.exerciseId,
      position: i + 1,
      target_sets: re.sets,
      target_reps: re.targetReps,
    })),
  })
  return id
}

export async function updateRoutine(routineId: string, draft: RoutineDraft) {
  const userId = await activeUserId()
  await patchCache<Routine[]>(userId, "routines", (prev) =>
    (prev ?? []).map((r) =>
      r.id === routineId
        ? {
            ...r,
            name: draft.name,
            description: draft.description ?? "",
            schedule: draft.schedule ?? "",
            color: draft.color,
            exercises: draft.exercises.map((re) => ({
              exerciseId: re.exerciseId,
              sets: re.sets,
              targetReps: re.targetReps,
            })),
          }
        : r,
    ),
  )
  await runMutation("updateRoutine", {
    routineId,
    name: draft.name,
    // Supabase's RPC type-gen flags function args as non-nullable even when
    // the Postgres parameter accepts NULL. Empty string is equivalent.
    description: draft.description ?? "",
    schedule: draft.schedule ?? "",
    color: draft.color,
    exercises: draft.exercises.map((re, i) => ({
      exercise_id: re.exerciseId,
      position: i + 1,
      target_sets: re.sets,
      target_reps: re.targetReps,
    })),
  })
}

export async function deleteRoutine(routineId: string) {
  const userId = await activeUserId()
  await patchCache<Routine[]>(userId, "routines", (prev) =>
    (prev ?? []).filter((r) => r.id !== routineId),
  )
  await runMutation("deleteRoutine", { routineId })
}

export async function reorderRoutines(orderedIds: string[]) {
  const userId = await activeUserId()
  await patchCache<Routine[]>(userId, "routines", (prev) => {
    if (!prev) return []
    const byId = new Map(prev.map((r) => [r.id, r]))
    const reordered: Routine[] = []
    for (const id of orderedIds) {
      const r = byId.get(id)
      if (r) reordered.push(r)
    }
    // Append any routines not in orderedIds (shouldn't happen, but defensive).
    for (const r of prev) {
      if (!orderedIds.includes(r.id)) reordered.push(r)
    }
    return reordered
  })
  await runMutation("reorderRoutines", { orderedIds })
}

// ---------------------------------------------------------------------
// profile mutations
// ---------------------------------------------------------------------
export async function updateProfile(
  userId: string,
  patch: { name?: string; handle?: string; bodyweight_kg?: number | null; goal?: string }
) {
  await runMutation("updateProfile", { userId, patch })
}

// ---------------------------------------------------------------------
// last-session lookup (prefill new sets with last session's values)
// ---------------------------------------------------------------------
type LastSessionSet = {
  set_number: number
  weight_kg: number
  reps: number
  rest_seconds: number | null
}

// Cache wrapper around the raw server-side prefill query. On success we
// merge the fresh result into a per-user `"prefill"` cache entry so that
// future offline starts have something to prefill with; on failure (no
// network) we fall back to whatever subset of the requested exercises is
// already cached. The cache is a plain Record (JSON-friendly for IDB).
async function getLastByExercise(
  userId: string | null,
  exerciseIds: string[],
  excludeWorkoutId: string | null,
): Promise<Map<string, LastSessionSet[]>> {
  if (exerciseIds.length === 0) return new Map()
  const cacheKey = "prefill"
  try {
    // Fail straight to the cache: supabase-js retries a failed read with
    // backoff, which would leave an offline Start spinning for ~7 seconds.
    if (!isOnline()) throw new Error("offline")
    const fresh = await fetchLastSessionSetsByExercise(exerciseIds, excludeWorkoutId)
    // An empty list records that it was looked up and never trained, which is
    // different from not knowing.
    for (const id of exerciseIds) if (!fresh.has(id)) fresh.set(id, [])
    const prior =
      (memCache.get(cacheKey) as Record<string, LastSessionSet[]> | undefined)
      ?? (await readCache<Record<string, LastSessionSet[]>>(userId, cacheKey))
      ?? {}
    const merged = { ...prior }
    for (const [k, v] of fresh) merged[k] = v
    memCache.set(cacheKey, merged)
    writeCache(userId, cacheKey, merged).catch(() => { /* ignore */ })
    return fresh
  } catch {
    const cached =
      (memCache.get(cacheKey) as Record<string, LastSessionSet[]> | undefined)
      ?? (await readCache<Record<string, LastSessionSet[]>>(userId, cacheKey))
      ?? {}
    const out = new Map<string, LastSessionSet[]>()
    for (const id of exerciseIds) {
      const v = cached[id]
      if (v) out.set(id, v)
    }
    return out
  }
}

async function fetchLastSessionSetsByExercise(
  exerciseIds: string[],
  excludeWorkoutId: string | null,
): Promise<Map<string, LastSessionSet[]>> {
  const out = new Map<string, LastSessionSet[]>()
  let missing = exerciseIds
  // Newest sessions first, a small page at a time. One page nearly always
  // covers a routine; otherwise ask again for only the exercises still missing.
  // Every row holds a completed set, so a full page always finds at least one.
  while (missing.length > 0) {
    const pageSize = Math.max(20, missing.length * 5)
    let query = supabase
      .from("workout_exercises")
      .select(`
        exercise_id,
        workouts!inner ( started_at, ended_at ),
        sets!inner ( set_number, weight_kg, reps, rest_seconds )
      `)
      .in("exercise_id", missing)
      .not("workouts.ended_at", "is", null)
      .eq("sets.done", true)
      .order("workouts(started_at)", { ascending: false })
      .limit(pageSize)
    if (excludeWorkoutId) query = query.neq("workout_id", excludeWorkoutId)
    const { data, error } = await query
    if (error) throw error

    for (const we of data) {
      if (out.has(we.exercise_id)) continue
      out.set(
        we.exercise_id,
        we.sets
          .map((s) => ({ ...s, weight_kg: Number(s.weight_kg) }))
          .sort((a, b) => a.set_number - b.set_number),
      )
    }
    if (data.length < pageSize) break
    missing = missing.filter((id) => !out.has(id))
  }
  return out
}

// Each exercise's best lift outside the given workout; `null` if there is none.
// Exercises left out of the map couldn't be looked up.
async function getBestByExercise(
  userId: string | null,
  exerciseIds: string[],
  workoutId: string,
  startedAt: string,
): Promise<Map<string, Lift | null>> {
  const out = new Map<string, Lift | null>()
  if (exerciseIds.length === 0) return out
  const started = new Date(startedAt).getTime()
  try {
    if (!isOnline()) throw new Error("offline")
    const { data, error } = await supabase
      .from("personal_records")
      .select("exercise_id, weight_kg, reps, achieved_at")
      .in("exercise_id", exerciseIds)
    if (error) throw error
    for (const id of exerciseIds) out.set(id, null)
    const setHere: string[] = []
    for (const { exercise_id, achieved_at, weight_kg, reps } of data) {
      if (!exercise_id || !achieved_at) continue
      if (new Date(achieved_at).getTime() === started) setHere.push(exercise_id)
      else out.set(exercise_id, { weight: Number(weight_kg), reps: reps ?? 0 })
    }
    // The record already comes from this workout (the app was reopened part-way
    // through it), so find the one it beat among the earlier sets.
    if (setHere.length > 0) {
      const rows = await fetchAllRows((from, to) =>
        supabase
          .from("workout_exercises")
          .select("exercise_id, sets!inner ( weight_kg, reps )", { count: "exact" })
          .in("exercise_id", setHere)
          .neq("workout_id", workoutId)
          .eq("sets.done", true)
          .order("id")
          .range(from, to),
      )
      for (const row of rows) {
        const lifts = row.sets.map((s) => ({ weight: Number(s.weight_kg), reps: s.reps }))
        const top = topSet(lifts)
        if (top && beats(top, out.get(row.exercise_id) ?? null)) out.set(row.exercise_id, top)
      }
    }
    return out
  } catch {
    const cached = (memCache.get("prs") as PR[] | undefined) ?? (await readCache<PR[]>(userId, "prs")) ?? []
    out.clear()
    for (const pr of cached) {
      if (!exerciseIds.includes(pr.exerciseId) || new Date(pr.date).getTime() === started) continue
      out.set(pr.exerciseId, { weight: pr.weight, reps: pr.reps })
    }
    return out
  }
}

type HistoryRecord = Record<string, ExerciseHistory>

const historyKey = (workoutId: string) => `before:${workoutId}`

function toHistory(
  exerciseIds: string[],
  last: Map<string, LastSessionSet[]>,
  best: Map<string, Lift | null>,
): HistoryRecord {
  const out: HistoryRecord = {}
  for (const id of exerciseIds) {
    const lastSets = last.get(id)
    out[id] = {
      last: lastSets && topSet(lastSets.map((s) => ({ weight: s.weight_kg, reps: s.reps }))),
      best: best.get(id),
    }
  }
  return out
}

// How each exercise stood before this workout. Normally saved when the workout
// starts; only looked up here if it was started on another device.
export function useExerciseHistory(workoutId: string, startedAt: string, exerciseIds: string[]) {
  const { user } = useAuth()
  const userId = user?.id ?? null
  const cacheKey = historyKey(workoutId)
  return useAsync<HistoryRecord>(async () => {
    const known = (memCache.get(cacheKey) as HistoryRecord | undefined)
      ?? (await readCache<HistoryRecord>(userId, cacheKey))
      ?? {}
    const missing = exerciseIds.filter((id) => known[id]?.last === undefined || known[id].best === undefined)
    if (!userId || missing.length === 0) return known
    const [last, best] = await Promise.all([
      getLastByExercise(userId, missing, workoutId),
      getBestByExercise(userId, missing, workoutId, startedAt),
    ])
    return { ...known, ...toHistory(missing, last, best) }
  }, [userId, cacheKey, exerciseIds.join("|")], {}, { cacheKey, userId })
}

function pickPrefillFor(
  setNumber: number,
  lastSets: LastSessionSet[] | undefined,
): { weight: number; reps: number; rest: number | null } {
  if (!lastSets || lastSets.length === 0) {
    return { weight: 0, reps: 0, rest: null }
  }
  // By place, not set_number: skipped and deleted sets leave gaps in those.
  const match = lastSets[setNumber - 1] ?? lastSets[lastSets.length - 1]
  return { weight: match.weight_kg, reps: match.reps, rest: match.rest_seconds }
}

// ---------------------------------------------------------------------
// workout detail by id
// ---------------------------------------------------------------------
export function useWorkout(workoutId: string | null) {
  const { user } = useAuth()
  const epoch = useOverrideEpoch()
  return useAsync<Workout | null>(async () => {
    if (!workoutId || !user) return null
    const [{ data, error }, overrides] = await Promise.all([
      supabase
        .from("workouts")
        .select(WORKOUT_SELECT)
        .eq("id", workoutId)
        .maybeSingle(),
      getOverridesMap(user.id),
    ])
    if (error) throw error
    return data ? rowToWorkout(data, overrides) : null
  }, [user?.id, workoutId, epoch], null, {
    cacheKey: `workout:${workoutId ?? "_"}`, userId: user?.id ?? null,
  })
}
