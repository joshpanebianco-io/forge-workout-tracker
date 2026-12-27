import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { closeApp, freshDevice, installBackend, launchQueue, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import type { FakePostgrest } from "./fake-postgrest"

beforeEach(freshDevice)
afterEach(async () => { await closeApp(); vi.restoreAllMocks(); setOnline(true) })

// Same numbers every run, so a failure can be repeated from its seed.
function randomFrom(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Set = { id: string; set_number: number; weight_kg: number; done: boolean }
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const inOrder = (sets: Set[]) => [...sets].sort((a, b) => a.set_number - b.set_number)
  .map(({ id, set_number, weight_kg, done }) => ({ id, set_number, weight_kg, done }))
const onServer = (backend: FakePostgrest) => inOrder(backend.tables.sets as unknown as Set[])

// Taps away at a workout on a terrible connection, in an app that keeps being
// closed, then lets everything through. What the server ends up with has to be
// exactly what was done.
async function session(seed: number, steps: number) {
  const random = randomFrom(seed)
  const pick = <T,>(from: T[]) => from[Math.floor(random() * from.length)]
  const tables = seedTables()
  addWorkout(tables, { id: "now", startedAt: minutesAgo(30), sets: [{ weight: 60, reps: 8, done: false }] })
  const backend = installBackend(tables)
  const parent = tables.workout_exercises[0].id
  let sets = onServer(backend)

  let smooth = false
  const answer = globalThis.fetch
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (smooth || !init?.method || init.method === "GET") return answer(url, init)
    await wait(random() * 4)
    const luck = random()
    if (luck < 0.1) throw new TypeError("Failed to fetch")
    if (luck < 0.2) return new Response("<html>Bad gateway</html>", { status: 502 })
    if (luck < 0.25) return Response.json({ code: "PGRST301", message: "JWT expired" }, { status: 401 })
    const res = await answer(url, init)
    if (luck < 0.35) throw new TypeError("Failed to fetch")
    return res
  })

  let queue = await launchQueue()
  const sending: Promise<void>[] = []
  for (let i = 0; i < steps; i++) {
    const set = pick(sets)
    const action = random()
    if (!set || action < 0.25) {
      const added = {
        id: `s-${seed}-${i}`, weight_kg: 60, done: false,
        set_number: Math.max(0, ...sets.map((s) => s.set_number)) + 1,
      }
      sets = [...sets, added]
      sending.push(queue.runMutation("addSet", {
        id: added.id, workoutExerciseId: parent, setNumber: added.set_number, weight: 60, reps: 8, rest: 90,
      }))
    } else if (action < 0.35) {
      sets = sets.filter((s) => s !== set)
      sending.push(queue.runMutation("deleteSet", { setId: set.id }))
    } else if (action < 0.7) {
      sets = sets.map((s) => (s === set ? { ...s, done: !s.done } : s))
      sending.push(queue.runMutation("toggleSetDone", { setId: set.id, done: !set.done }))
    } else {
      const weight_kg = Math.round(random() * 100)
      sets = sets.map((s) => (s === set ? { ...s, weight_kg } : s))
      sending.push(queue.runMutation("updateSets", { updates: [{ ids: [set.id], patch: { weight_kg } }] }))
    }
    if (random() < 0.7) await wait(random() * 5)
    if (random() < 0.1) setOnline(!navigator.onLine)
    if (random() < 0.2) window.dispatchEvent(new Event("online"))
    if (random() < 0.05) {
      await wait(5)
      queue = await launchQueue()
    }
  }

  smooth = true
  setOnline(true)
  await vi.waitFor(async () => {
    window.dispatchEvent(new Event("online"))
    expect(await queue.getQueueLength()).toBe(0)
  }, { timeout: 5000, interval: 20 })
  expect(queue.getRefusedChanges()).toEqual([])
  expect(onServer(backend)).toEqual(inOrder(sets))
}

it.each([1, 2, 3, 4, 5, 6, 7, 8])("loses nothing on a terrible connection (seed %i)", (seed) => session(seed, 120), 20_000)

it("keeps a change made at the very moment another one finishes saving", async () => {
  const tables = seedTables()
  addWorkout(tables, { id: "now", startedAt: minutesAgo(30), sets: [{ weight: 60, reps: 8, done: false }] })
  const backend = installBackend(tables)
  const parent = tables.workout_exercises[0].id
  const queue = await launchQueue()
  const add = (setNumber: number) => queue.runMutation("addSet", {
    id: `s-${setNumber}`, workoutExerciseId: parent, setNumber, weight: 60, reps: 8, rest: 90,
  })
  const answer = globalThis.fetch
  const second: Promise<void>[] = []
  for (let moment = 0; moment < 120; moment++) {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await answer(url, init)
      vi.stubGlobal("fetch", answer)
      let later = Promise.resolve()
      for (let i = 0; i < moment; i++) later = later.then(() => {})
      later.then(() => { second.push(add(1001 + moment)) })
      return res
    })
    await add(2 + moment)
    await wait(1)
  }
  await Promise.all(second)
  expect(second).toHaveLength(120)
  expect(backend.tables.sets.filter((s) => Number(s.set_number) > 1000)).toHaveLength(120)
}, 20_000)
