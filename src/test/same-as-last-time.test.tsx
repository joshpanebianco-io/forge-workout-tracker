import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import { fmtTarget, targetsFrom } from "@/lib/lifts"
import type { FakePostgrest, Tables } from "./fake-postgrest"
import type { ExerciseLog } from "@/lib/types"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }))
let backend: FakePostgrest
beforeEach(freshDevice)
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

const target = (exerciseId: string) => {
  const re = backend.tables.routine_exercises.find((r) => r.exercise_id === exerciseId)!
  return [re.target_sets, re.target_reps]
}
const openSets = (exerciseId: string) => {
  const open = backend.tables.workouts.find((w) => w.ended_at == null)!
  const we = backend.tables.workout_exercises.find((x) => x.workout_id === open.id && x.exercise_id === exerciseId)!
  return backend.tables.sets.filter((s) => s.workout_exercise_id === we.id)
    .sort((a, b) => Number(a.set_number) - Number(b.set_number)).map((s) => [s.weight_kg, s.reps])
}
async function openHome(tables: Tables) {
  backend = installBackend(tables)
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
}
async function finish() {
  await tap("Finish workout")
  await tap("Finish")
  await screen.findByText("Workout saved")
  await settle()
}
const PYRAMID = [[60, 13], [90, 7], [90, 7], [100, 4]].map(([weight, reps]) => ({ weight, reps, done: true }))

// An open bench session: four sets ticked, one left.
function openBench() {
  const tables = seedTables()
  addWorkout(tables, { id: "now", startedAt: minutesAgo(30), sets: [...PYRAMID, { weight: 100, reps: 4, done: false }] })
  return tables
}

describe("finishing a workout", () => {
  it("makes the routine start with the same sets and reps next time", async () => {
    await openHome(openBench())
    await userEvent.click(screen.getByText("Continue"))
    await finish()
    expect(target("ex-bench")).toEqual([4, "4-13"])
    expect(target("ex-ohp")).toEqual([2, "8"])

    await tap("Done")
    await settle()
    await tap("Start Push Day")
    await screen.findByText("Finish workout")
    await settle()
    expect(openSets("ex-bench")).toEqual([[60, 13], [90, 7], [90, 7], [100, 4]])
    expect(screen.getByText("4 × 4–13 reps")).toBeTruthy()
  })

  it("does the same offline", async () => {
    await openHome(openBench())
    await userEvent.click(screen.getByText("Continue"))
    setOnline(false)
    await finish()
    expect(target("ex-bench")).toEqual([2, "8"])
    act(() => setOnline(true))
    await waitFor(() => expect(target("ex-bench")).toEqual([4, "4-13"]))
  })

  it("does the same when it closes itself after 2 hours", async () => {
    const tables = openBench()
    tables.workouts[0].started_at = minutesAgo(130)
    await openHome(tables)
    await screen.findByText("Workout auto-saved")
    await settle()
    expect(target("ex-bench")).toEqual([4, "4-13"])
  })

  it("still counts as saved if the routine can't be updated", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await openHome(openBench())
    const working = globalThis.fetch
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PATCH" && String(input).includes("/routine_exercises")
        ? new Response('{"message":"Not allowed"}', { status: 403 }) : working(input, init))
    await userEvent.click(screen.getByText("Continue"))
    await finish()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(backend.tables.workouts[0].ended_at).toBeTruthy()
  })
})

it("fills sets in order when one was skipped last time", async () => {
  const tables = seedTables()
  tables.routine_exercises[0].target_sets = 3
  addWorkout(tables, {
    id: "past", startedAt: minutesAgo(3000), endedAt: minutesAgo(2940), durationMin: 60,
    sets: [{ weight: 60, reps: 12, done: true }, { weight: 70, reps: 10, done: false }, { weight: 80, reps: 8, done: true }, { weight: 90, reps: 6, done: true }],
  })
  await openHome(tables)
  await tap("Start Push Day")
  await screen.findByText("Finish workout")
  await settle()
  expect(openSets("ex-bench")).toEqual([[60, 12], [80, 8], [90, 6]])
})

it("works out targets from ticked sets only", () => {
  const log = (id: string, reps: [number, boolean][]) => ({
    id, position: 1, exercise: { id }, sets: reps.map(([r, done], i) => ({ id: `${id}${i}`, setNumber: i + 1, weight: 1, reps: r, done })),
  }) as unknown as ExerciseLog
  expect(targetsFrom([
    log("same", [[10, true], [10, true]]), log("range", [[13, true], [7, true], [20, false]]), log("skipped", [[8, false]]),
  ])).toEqual([{ exerciseId: "same", sets: 2, targetReps: "10" }, { exerciseId: "range", sets: 2, targetReps: "7-13" }])
  expect([fmtTarget(4, "10"), fmtTarget(7, "4-13"), fmtTarget(3, "AMRAP")]).toEqual(["4 × 10 reps", "7 × 4–13 reps", "3 × AMRAP"])
})
