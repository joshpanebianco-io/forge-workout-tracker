import { beforeEach, expect, it } from "vitest"
import { act, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import type { Tables } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string) => userEvent.click(screen.getByRole("button", { name }))
beforeEach(freshDevice)

async function openHome(tables: Tables = seedTables()) {
  const backend = installBackend(tables)
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  return backend
}
const shown = () => screen.getAllByRole("listitem").map((li) => li.textContent)

it("lists the routine in order with its sets and reps, then starts it", async () => {
  const tables = seedTables()
  Object.assign(tables.routine_exercises[0], { position: 9, target_sets: 7, target_reps: "4-13" })
  const backend = await openHome(tables)
  await tap("Push Day")
  await screen.findByText("Starts with, in this order")
  await settle()
  expect(shown()).toEqual([
    "1Overhead PressShoulders2 × 8", "2Triceps PushdownTriceps2 × 8", "3Bench PressChest7 × 4–13",
  ])
  expect(backend.tables.workouts).toHaveLength(0)
  await tap("Start workout")
  await screen.findByText("Finish workout")
  await settle()
  expect(backend.tables.workouts).toHaveLength(1)
  expect(backend.tables.sets).toHaveLength(11)
})

it("opens from saved data when offline", async () => {
  await openHome()
  act(() => setOnline(false))
  await tap("Push Day")
  await screen.findByText("Bench Press")
  expect(shown()).toHaveLength(3)
})

it("can't start a second workout", async () => {
  const tables = seedTables()
  addWorkout(tables, { id: "open", startedAt: minutesAgo(5) })
  await openHome(tables)
  await userEvent.click(screen.getByRole("button", { name: "Push Day" }))
  expect(await screen.findByText("Finish your open workout first.")).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start workout" }).disabled).toBe(true)
})

it("says so when the routine is empty", async () => {
  await openHome({ ...seedTables(), routine_exercises: [] })
  await tap("Push Day")
  expect(await screen.findByText(/No exercises yet/)).toBeTruthy()
  expect(within(document.body).queryAllByRole("listitem")).toHaveLength(0)
})
