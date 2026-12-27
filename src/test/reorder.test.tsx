import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { seedTables } from "./fixtures"
import type { FakePostgrest } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }))

let backend: FakePostgrest
beforeEach(async () => {
  // jsdom has no layout, and dragging works from where the rows are.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const row = this.closest("li")
    const top = row ? [...row.parentElement!.children].indexOf(row) * 64 : 0
    return { x: 0, y: top, left: 0, top, width: 300, height: 56, right: 300, bottom: top + 56, toJSON() {} }
  })
  await freshDevice()
  backend = installBackend(seedTables())
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  await tap("Start Push Day")
  await screen.findByText("Finish workout")
  await settle()
})
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

const onScreen = () => screen.getAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label")!.slice(7))
const inOrder = (table: string, parent: string, id: unknown) => backend.tables[table]
  .filter((r) => r[parent] === id)
  .sort((a, b) => Number(a.position) - Number(b.position))
  .map((r) => r.exercise_id)
const savedWorkout = () => inOrder("workout_exercises", "workout_id", backend.tables.workouts[0].id)
const savedRoutine = () => inOrder("routine_exercises", "routine_id", "rt-push")

async function moveUp(name: string, places: number) {
  screen.getByRole("button", { name: `Move ${name}` }).focus()
  await userEvent.keyboard(" ")
  await settle(50)
  for (let i = 0; i < places; i++) { await userEvent.keyboard("{ArrowUp}"); await settle(50) }
  await userEvent.keyboard(" ")
  await settle(50)
}
async function putPushdownFirst({ alsoRoutine = false } = {}) {
  await tap("Reorder")
  await moveUp("Triceps Pushdown", 2)
  if (alsoRoutine) await userEvent.click(screen.getByRole("switch"))
  await tap("Done")
  await waitFor(() => expect(screen.queryByText("Reorder exercises")).toBeNull())
  await settle()
}

const MOVED = ["ex-pushdown", "ex-bench", "ex-ohp"]
const ORIGINAL = ["ex-bench", "ex-ohp", "ex-pushdown"]

it("moves an exercise for this workout only", async () => {
  await putPushdownFirst()
  expect(onScreen()).toEqual(["Triceps Pushdown", "Bench Press", "Overhead Press"])
  expect(savedWorkout()).toEqual(MOVED)
  expect(savedRoutine()).toEqual(ORIGINAL)
})

it("changes the routine too when asked, keeping its sets and targets", async () => {
  await putPushdownFirst({ alsoRoutine: true })
  expect(savedRoutine()).toEqual(MOVED)
  expect(backend.tables.routine_exercises.every((r) => r.target_sets === 2 && r.target_reps === "8")).toBe(true)
  expect(backend.tables.routines[0]).toMatchObject({ name: "Push Day", schedule: "Mon" })
  expect(screen.getByText("Order saved to Push Day")).toBeTruthy()
})

it("can be undone, in the routine as well", async () => {
  await putPushdownFirst({ alsoRoutine: true })
  await tap("Undo")
  await settle()
  expect(onScreen()).toEqual(["Bench Press", "Overhead Press", "Triceps Pushdown"])
  expect(savedWorkout()).toEqual(ORIGINAL)
  expect(savedRoutine()).toEqual(ORIGINAL)
})

it("keeps an added exercise in the routine where it was dragged to", async () => {
  await tap("Add exercise")
  await userEvent.type(await screen.findByPlaceholderText(/Search/), "seated row")
  await userEvent.click(await screen.findByText("Seated Row"))
  await tap(/^Add 1/)
  await screen.findByRole("button", { name: "Remove Seated Row" })
  await tap("Reorder")
  await moveUp("Seated Row", 2)
  await tap("Done")
  await settle()
  const card = screen.getByRole("button", { name: "Remove Seated Row" }).closest<HTMLElement>(".overflow-hidden")!
  await userEvent.click(card.querySelector('[aria-label="Mark set 1 done"]')!)
  await userEvent.type(await screen.findByLabelText("Weight (kg)"), "50")
  await userEvent.type(screen.getByLabelText("Reps"), "10")
  await tap("Save and tick set 1")
  await settle()
  await tap("Finish workout")
  await tap("Finish")
  await screen.findByText("Workout saved")
  await settle()
  await tap("Keep Seated Row in Push Day")
  await settle()
  expect(backend.tables.routine_exercises
    .sort((a, b) => Number(a.position) - Number(b.position)).map((r) => r.exercise_id))
    .toEqual(["ex-bench", "ex-row", "ex-ohp", "ex-pushdown"])
})

it("keeps ticked sets, and lets you add an exercise afterwards", async () => {
  const bench = () => within(screen.getByRole("button", { name: "Remove Bench Press" }).parentElement!.parentElement!)
  await userEvent.click(bench().getAllByText("8")[0])
  await userEvent.clear(screen.getByLabelText("Weight (kg)"))
  await userEvent.type(screen.getByLabelText("Weight (kg)"), "60")
  await tap("Save and tick set 1")
  await settle()
  await putPushdownFirst()
  const benchRow = backend.tables.workout_exercises.find((w) => w.exercise_id === "ex-bench")!
  expect(backend.tables.sets.filter((s) => s.workout_exercise_id === benchRow.id && s.done)).toHaveLength(1)

  await tap("Add exercise")
  await userEvent.type(await screen.findByPlaceholderText(/Search by name/), "row")
  await userEvent.click(await screen.findByText("Seated Row"))
  await userEvent.click(screen.getByRole("button", { name: /^Add 1/ }))
  await settle()
  expect(savedWorkout()).toEqual([...MOVED, "ex-row"])
})

it("works offline and syncs later", async () => {
  setOnline(false)
  await putPushdownFirst({ alsoRoutine: true })
  expect(onScreen()[0]).toBe("Triceps Pushdown")
  expect(savedWorkout()).toEqual(ORIGINAL)
  act(() => setOnline(true))
  await waitFor(() => expect(savedRoutine()).toEqual(MOVED))
  expect(savedWorkout()).toEqual(MOVED)
})

it("puts the order back and says why if the server refuses", async () => {
  const working = globalThis.fetch
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" && String(input).includes("/workout_exercises")
      ? new Response('{"message":"Not allowed"}', { status: 403 }) : working(input, init))
  await tap("Reorder")
  await moveUp("Triceps Pushdown", 2)
  await tap("Done")
  expect(await screen.findByText("Not allowed")).toBeTruthy()
  expect(onScreen()).toEqual(["Bench Press", "Overhead Press", "Triceps Pushdown"])
})

it("changes nothing when closed without saving", async () => {
  const before = backend.log.length
  await tap("Reorder")
  await moveUp("Triceps Pushdown", 1)
  await userEvent.keyboard("{Escape}")
  await settle()
  expect(savedWorkout()).toEqual(ORIGINAL)
  expect(backend.log.slice(before).filter((r) => r.method !== "GET")).toEqual([])
})
