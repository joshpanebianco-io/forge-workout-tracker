import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, USER_ID } from "./fixtures"
import type { FakePostgrest } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

let backend: FakePostgrest
beforeEach(async () => {
  await freshDevice()
  backend = installBackend()
})
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

async function openWorkoutTab() {
  await userEvent.click(await screen.findByText("Workout"))
  await screen.findByText("Pick a routine")
}

it("has real names for a routine started offline, having only ever opened Home", async () => {
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  act(() => setOnline(false))
  await openWorkoutTab()
  await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
  expect(await screen.findByText("Bench Press")).toBeTruthy()
  expect(screen.queryByText(/Full Body/)).toBeNull()
})

it("still has routines and the open session when launched offline", async () => {
  addWorkout(backend.tables, { id: "w-open", title: "Leg Day", startedAt: minutesAgo(10) })
  const first = await launch((m) => <m.App />)
  await screen.findByText("Continue")
  await settle()
  first.unmount()
  setOnline(false)
  await launch((m) => <m.App />)
  expect(await screen.findByText("Continue")).toBeTruthy()
  expect(screen.getByText("Push Day")).toBeTruthy()
})

it("loads the exercise catalogue once, not on every launch", async () => {
  const first = await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  first.unmount()
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  expect(backend.count("GET", "exercises")).toBe(1)
})

it("shows a rename in the open session without leaving the tab", async () => {
  const { modules } = await launch((m) => <m.App />)
  await openWorkoutTab()
  await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
  await screen.findByText("Bench Press")
  await act(() => modules.api.renameExercise({ id: "ex-bench", userId: null }, USER_ID, "Paused Bench"))
  expect(await screen.findByText("Paused Bench")).toBeTruthy()
  await settle()
  expect(screen.queryByText("Bench Press")).toBeNull()
})

it("drops the phantom session and shows the real one if another device already has one open", async () => {
  await launch((m) => <m.App />)
  await openWorkoutTab()
  await settle()
  addWorkout(backend.tables, { id: "w-other", title: "Leg Day", startedAt: minutesAgo(10) })
  await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
  expect(await screen.findByRole("heading", { name: "Leg Day" })).toBeTruthy()
  expect(backend.tables.workouts.map((w) => w.id)).toEqual(["w-other"])
})

it("explains why a workout couldn't start", async () => {
  await launch((m) => <m.App />)
  await openWorkoutTab()
  await settle()
  const respond = globalThis.fetch
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" && String(input).includes("/workouts")
      ? Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "permission denied" }), { status: 403 }))
      : respond(input, init))
  await userEvent.click(screen.getByText("Empty workout"))
  expect((await screen.findByRole("alert")).textContent).toBe("permission denied")
  expect(screen.getByText("Pick a routine")).toBeTruthy()
})

it("finishes saving a start whose connection dropped halfway", async () => {
  await launch((m) => <m.App />)
  await openWorkoutTab()
  // Let the retry that runs half a second after launch go by first.
  await settle(600)
  const respond = globalThis.fetch
  let dropped = false
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (!dropped && init?.method === "POST" && String(input).includes("/workout_exercises")) {
      dropped = true
      return Promise.reject(new TypeError("Failed to fetch"))
    }
    return respond(input, init)
  })
  await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
  await screen.findByText("Finish workout")
  await settle()
  expect(dropped).toBe(true)
  expect(backend.tables.workouts).toHaveLength(1)
  expect(backend.tables.workout_exercises).toHaveLength(0)
  act(() => setOnline(true))
  await waitFor(() => expect(backend.tables.sets).toHaveLength(6))
  expect(backend.tables.workout_exercises).toHaveLength(3)
})

it("keeps a set ticked off when an older response arrives afterwards", async () => {
  // Reopening a tab only refetches once a minute has passed.
  let skipped = 0
  const real = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => real() + skipped * 61_000)
  await launch((m) => <m.App />)
  await openWorkoutTab()
  await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
  await screen.findByText("Finish workout")
  await settle()
  for (const s of backend.tables.sets) Object.assign(s, { weight_kg: 60, reps: 8 })
  skipped++
  await userEvent.click(screen.getByText("Home"))
  await screen.findByText("0 of 6 sets", { exact: false })
  await settle()

  skipped++
  const release = backend.hold((r) => r.method === "GET" && r.url.includes("ended_at=is.null"))
  await userEvent.click(screen.getByText("Workout"))
  await userEvent.click((await screen.findAllByLabelText("Mark set 1 done"))[0])
  await waitFor(() => expect(backend.tables.sets.filter((s) => s.done)).toHaveLength(1))
  release()
  await settle()

  act(() => setOnline(false))
  await userEvent.click(screen.getByText("Home"))
  expect(await screen.findByText("1 of 6 sets", { exact: false })).toBeTruthy()
})
