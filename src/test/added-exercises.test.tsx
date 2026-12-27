import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import { withExerciseKept } from "@/lib/lifts"
import type { FakePostgrest, Tables } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }))
let backend: FakePostgrest
beforeEach(freshDevice)
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

const sorted = (table: string, key: string, where: (r: Record<string, unknown>) => boolean) =>
  backend.tables[table].filter(where).sort((a, b) => Number(a[key]) - Number(b[key]))
const savedSets = (exerciseId: string) => {
  const open = backend.tables.workouts.find((w) => w.ended_at == null)!
  const we = backend.tables.workout_exercises.find((x) => x.workout_id === open.id && x.exercise_id === exerciseId)
  return sorted("sets", "set_number", (s) => s.workout_exercise_id === we?.id)
    .map((s) => [s.set_number, s.weight_kg, s.reps, s.rest_seconds, s.done])
}
const routine = () => sorted("routine_exercises", "position", (r) => r.routine_id === "rt-push")
  .map((r) => [r.exercise_id, r.target_sets, r.target_reps])

const PAST_ROWS = [
  { weight: 40, reps: 12, done: true }, { weight: 45, reps: 11, done: false },
  { weight: 50, reps: 10, done: true }, { weight: 55, reps: 8, done: true },
]
function withPastRows() {
  const tables = seedTables()
  addWorkout(tables, {
    id: "past", exerciseId: "ex-row", startedAt: minutesAgo(3000), endedAt: minutesAgo(2940), durationMin: 60, sets: PAST_ROWS,
  })
  addWorkout(tables, {
    id: "past-bench", startedAt: minutesAgo(6000), endedAt: minutesAgo(5940), durationMin: 60,
    sets: [{ weight: 60, reps: 8, done: true }],
  })
  return tables
}
async function startPushDay(tables: Tables) {
  backend = installBackend(tables)
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  await tap("Start Push Day")
  await screen.findByText("Finish workout")
  await settle()
}
async function addSeatedRow() {
  await tap("Add exercise")
  await userEvent.type(await screen.findByPlaceholderText(/Search/), "seated row")
  await userEvent.click(await screen.findByText("Seated Row"))
  await tap(/^Add 1/)
  await screen.findByRole("button", { name: "Remove Seated Row" })
  await settle()
}
const tick = async (name: string, set: number) => {
  const card = screen.getByRole("button", { name: `Remove ${name}` }).closest<HTMLElement>(".overflow-hidden")!
  await userEvent.click(card.querySelector(`[aria-label="Mark set ${set} done"]`)!)
  await settle()
}
async function finish() {
  await tap("Finish workout")
  await tap("Finish")
  await screen.findByText("Workout saved")
  await settle()
}

describe("adding an exercise mid-workout", () => {
  const LAST_TIME = [[1, 40, 12, 90, false], [2, 50, 10, 90, false], [3, 55, 8, 90, false]]

  it("starts with the sets done last time", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    expect(savedSets("ex-row")).toEqual(LAST_TIME)
    expect(screen.getAllByText("0/9")).toBeTruthy()
  })

  it("does the same offline, once it's back online", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tap("Remove Seated Row")
    await tap("Remove")
    await settle()
    act(() => setOnline(false))
    await addSeatedRow()
    expect(savedSets("ex-row")).toEqual([])
    act(() => setOnline(true))
    await waitFor(() => expect(savedSets("ex-row")).toEqual(LAST_TIME))
  })

  it("starts with one set if it's never been done", async () => {
    await startPushDay(seedTables())
    await addSeatedRow()
    expect(savedSets("ex-row").map(([n, kg, reps]) => [n, kg, reps])).toEqual([[1, 0, 0]])
  })

  it("still saves one that an older version queued", async () => {
    await startPushDay(seedTables())
    const { runMutation } = await import("@/lib/mutation-queue")
    await runMutation("addExerciseToWorkout", {
      workoutId: backend.tables.workouts[0].id, workoutExerciseId: "we-old", exerciseId: "ex-row", position: 9,
      initialSetId: "set-old", initialWeight: 40, initialReps: 12, initialRest: 60,
    })
    expect(savedSets("ex-row")).toEqual([[1, 40, 12, 60, false]])
  })
})

describe("keeping an added exercise", () => {
  const keep = () => screen.getByRole("button", { name: "Keep Seated Row in Push Day" })

  async function finishWithRows() {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tick("Bench Press", 1)
    await tick("Seated Row", 1)
    await tick("Seated Row", 2)
    await finish()
  }

  it("adds it in the spot it had in the workout, and takes it out again", async () => {
    await finishWithRows()
    expect(screen.getByText("Keep this in Push Day?")).toBeTruthy()
    expect(screen.getByText("2 × 10–12")).toBeTruthy()
    const before = [["ex-bench", 1, "8"], ["ex-ohp", 2, "8"], ["ex-pushdown", 2, "8"]]
    expect(routine()).toEqual(before)

    await userEvent.click(keep())
    await settle()
    expect(keep().textContent).toBe(" Added")
    expect(routine()).toEqual([...before, ["ex-row", 2, "10-12"]])

    await userEvent.click(keep())
    await settle()
    expect(keep().textContent).toBe("Add")
    expect(routine()).toEqual(before)

    await userEvent.click(keep())
    await settle()
    await tap("Done")
    await settle()
    await tap("Start Push Day")
    await screen.findByText("Finish workout")
    await settle()
    expect(savedSets("ex-row").map(([, kg, reps]) => [kg, reps])).toEqual([[40, 12], [50, 10]])
  })

  it("works offline and saves once back online", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tick("Seated Row", 1)
    act(() => setOnline(false))
    await finish()
    await userEvent.click(keep())
    await settle()
    expect(keep().textContent).toBe(" Added")
    expect(routine()).toHaveLength(3)
    act(() => setOnline(true))
    await waitFor(() => expect(routine().at(-1)).toEqual(["ex-row", 1, "12"]))
    expect(routine()).toHaveLength(4)
    expect(backend.tables.workouts.every((w) => w.ended_at != null)).toBe(true)
  })

  it("waits for the workout to be saved first", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tick("Seated Row", 1)
    const real = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") await held
      return real(url, init)
    })
    await finish()
    expect(keep().hasAttribute("disabled")).toBe(true)
    release()
    await waitFor(() => expect(keep().hasAttribute("disabled")).toBe(false))
  })

  it("says so if it couldn't be saved", async () => {
    await finishWithRows()
    const real = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => String(url).includes("update_routine")
      ? Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "Not allowed." }), { status: 403 }))
      : real(url, init))
    await userEvent.click(keep())
    expect((await screen.findByRole("alert")).textContent).toContain("Not allowed.")
    await waitFor(() => expect(keep().textContent).toBe("Add"))
    expect(screen.getByText("Workout saved")).toBeTruthy()
  })

  it("isn't offered for one that was added but not done", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tick("Bench Press", 1)
    await finish()
    expect(screen.getByText("1 set, best 60 kg × 8")).toBeTruthy()
    expect(screen.queryByText(/^Keep /)).toBeNull()
  })

  it("isn't offered when the workout didn't save", async () => {
    await startPushDay(withPastRows())
    await addSeatedRow()
    await tick("Seated Row", 1)
    const real = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => init?.method === "PATCH"
      ? Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "Not allowed." }), { status: 403 }))
      : real(url, init))
    await tap("Finish workout")
    await tap("Finish")
    await screen.findByText("Not saved")
    expect(screen.queryByText(/^Keep /)).toBeNull()
  })
})

it("puts a kept exercise below the one it was below in the workout", () => {
  const ex = (exerciseId: string) => ({ exerciseId, sets: 3, targetReps: "8" })
  const order = (inRoutine: string[], workout: string[], id: string) =>
    withExerciseKept(inRoutine.map(ex), ex(id), workout).map((e) => e.exerciseId).join("")
  expect(order(["a", "b", "c"], ["a", "x", "b", "c"], "x")).toBe("axbc")
  expect(order(["a", "b"], ["x", "a", "b"], "x")).toBe("xab")
  expect(order(["a", "b"], ["a", "x", "y", "b"], "y")).toBe("ayb")
  expect(order(["a", "y", "b"], ["a", "x", "y", "b"], "x")).toBe("axyb")
  expect(order(["a", "b", "c"], ["b", "x"], "x")).toBe("abxc")
  expect(order([], ["x"], "x")).toBe("x")
})
