import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import type { FakePostgrest, Tables } from "./fake-postgrest"

const DAY = 24 * 60
const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }))

let backend: FakePostgrest
beforeEach(freshDevice)
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

async function openHome(tables: Tables = seedTables()) {
  backend = installBackend(tables)
  const app = await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  return app
}

async function startPushDay(tables?: Tables) {
  const app = await openHome(tables)
  await tap("Start Push Day")
  await screen.findByText("Finish workout")
  await settle()
  return app
}

// One exercise card in the open session.
const card = (name: string) =>
  within(screen.getByRole("button", { name: `Remove ${name}` }).parentElement!.parentElement!)
const setsOf = (exerciseId: string) => {
  const we = backend.tables.workout_exercises.find((x) => x.exercise_id === exerciseId
    && backend.tables.workouts.some((w) => w.id === x.workout_id && w.ended_at == null))!
  return backend.tables.sets
    .filter((s) => s.workout_exercise_id === we.id)
    .sort((a, b) => Number(a.set_number) - Number(b.set_number))
    .map((s) => [s.weight_kg, s.reps, s.done])
}
async function fill(label: string, value: string) {
  const input = screen.getByLabelText(label)
  await userEvent.clear(input)
  await userEvent.type(input, value)
}
const pastBench = (weight: number, reps: number, daysAgo = 3) => {
  const tables = seedTables()
  addWorkout(tables, {
    id: `past-${daysAgo}`, startedAt: minutesAgo(daysAgo * DAY), endedAt: minutesAgo(daysAgo * DAY - 60),
    durationMin: 60, sets: [{ weight: weight - 10, reps, done: true }, { weight, reps, done: true }],
  })
  return tables
}

describe("routines on Home", () => {
  it("starts one in a single tap, keeping its muscle groups on the card", async () => {
    const tables = seedTables()
    tables.routines[0].description = "Chest · Shoulders · Triceps"
    await openHome(tables)
    expect(screen.getByText("Chest · Shoulders · Triceps")).toBeTruthy()
    await tap("Start Push Day")
    expect(await screen.findByText("Bench Press")).toBeTruthy()
    await settle()
    expect(backend.tables.workouts).toHaveLength(1)
  })

  it("doesn't start again when coming back to the Workout tab", async () => {
    await startPushDay()
    await userEvent.click(screen.getByLabelText("Workout options"))
    await userEvent.click(screen.getByText("Discard workout"))
    await userEvent.click(screen.getByText("Discard"))
    await screen.findByText("Pick a routine")
    await tap("Home")
    await tap("Workout")
    await screen.findByText("Pick a routine")
    await settle()
    expect(backend.tables.workouts).toHaveLength(0)
  })

  it("shows why if it can't start", async () => {
    await openHome()
    addWorkout(backend.tables, { id: "w-other", title: "Leg Day", startedAt: minutesAgo(10) })
    backend.tables.workouts[0].user_id = "00000000-0000-4000-8000-000000000001"
    await tap("Start Push Day")
    expect(await screen.findByRole("heading", { name: "Leg Day" })).toBeTruthy()
    expect(backend.tables.workouts.map((w) => w.id)).toEqual(["w-other"])
  })

  it("edits from the pencil, and can't start a second workout", async () => {
    const tables = seedTables()
    addWorkout(tables, { id: "open", startedAt: minutesAgo(5) })
    await openHome(tables)
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start Push Day" }).disabled).toBe(true)
    await tap("Edit Push Day")
    expect(await screen.findByText("Edit routine")).toBeTruthy()
  })
})

describe("logging sets", () => {
  it("saves and ticks in one go, and carries the numbers down", async () => {
    await startPushDay()
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 1 done"))
    expect(screen.getByLabelText<HTMLInputElement>("Reps").value).toBe("8")
    expect(screen.getByText("Also fills set 2")).toBeTruthy()
    await fill("Weight (kg)", "60")
    await tap("Save and tick set 1")
    await screen.findByText("Resting")
    await settle()
    expect(setsOf("ex-bench")).toEqual([[60, 8, true], [60, 8, false]])
    expect(setsOf("ex-ohp")).toEqual([[0, 8, false], [0, 8, false]])

    await userEvent.click(card("Bench Press").getByLabelText("Mark set 2 done"))
    await settle()
    expect(setsOf("ex-bench")).toEqual([[60, 8, true], [60, 8, true]])
  })

  it("leaves alone later sets that are ticked or have their own numbers", async () => {
    await startPushDay(pastBench(60, 8))
    expect(setsOf("ex-bench")).toEqual([[50, 8, false], [60, 8, false]])
    await userEvent.click(card("Bench Press").getAllByText("50")[0])
    expect(screen.queryByText(/Also fills/)).toBeNull()
    await fill("Weight (kg)", "55")
    await tap("Save without ticking")
    await settle()
    expect(setsOf("ex-bench")).toEqual([[55, 8, false], [60, 8, false]])
    expect(screen.queryByText("Resting")).toBeNull()
  })

  it("keeps the editor open with the reason if the server refuses", async () => {
    await startPushDay()
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 1 done"))
    await fill("Weight (kg)", "60")
    const real = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => init?.method === "PATCH"
      ? Promise.resolve(new Response(JSON.stringify({ code: "23514", message: "weight out of range" }), { status: 400 }))
      : real(url, init))
    await tap("Save and tick set 1")
    expect((await screen.findByRole("alert")).textContent).toContain("weight out of range")
    expect(screen.queryByText("Resting")).toBeNull()
    expect(card("Bench Press").getByText(/0\/2/)).toBeTruthy()
  })

  it("syncs sets saved offline", async () => {
    await startPushDay()
    act(() => setOnline(false))
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 1 done"))
    await fill("Weight (kg)", "60")
    await tap("Save and tick set 1")
    await settle()
    expect(setsOf("ex-bench")).toEqual([[0, 8, false], [0, 8, false]])
    act(() => setOnline(true))
    await waitFor(() => expect(setsOf("ex-bench")).toEqual([[60, 8, true], [60, 8, false]]))
  })
})

describe("deleting a set", () => {
  it("can be undone, tick and numbers included", async () => {
    await startPushDay(pastBench(60, 8))
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 1 done"))
    await userEvent.click(card("Bench Press").getByLabelText("Delete set 1"))
    await settle()
    expect(setsOf("ex-bench")).toEqual([[60, 8, false]])
    expect(screen.getByText("Set 1 deleted")).toBeTruthy()
    await tap("Undo")
    await settle()
    expect(setsOf("ex-bench")).toEqual([[50, 8, true], [60, 8, false]])
    expect(card("Bench Press").getByText(/1\/2/)).toBeTruthy()
    expect(screen.queryByText("Set 1 deleted")).toBeNull()
  })

  it("comes back even if undone before the delete has reached the server", async () => {
    await startPushDay()
    const real = globalThis.fetch
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") await new Promise((r) => setTimeout(r, 200))
      return real(url, init)
    })
    await userEvent.click(card("Bench Press").getByLabelText("Delete set 2"))
    await tap("Undo")
    await settle(500)
    expect(setsOf("ex-bench")).toHaveLength(2)
    expect(card("Bench Press").getByText(/0\/2/)).toBeTruthy()
  })

  it("comes back after another set has taken its number", async () => {
    await startPushDay()
    await userEvent.click(card("Bench Press").getByLabelText("Delete set 2"))
    await userEvent.click(card("Bench Press").getByText("Add set"))
    await settle()
    await tap("Undo")
    await settle()
    expect(setsOf("ex-bench")).toHaveLength(3)
    expect(card("Bench Press").getByText(/0\/3/)).toBeTruthy()
  })

  it("can be undone offline", async () => {
    await startPushDay()
    act(() => setOnline(false))
    await userEvent.click(card("Bench Press").getByLabelText("Delete set 2"))
    await settle()
    await tap("Undo")
    await settle()
    expect(card("Bench Press").getByText(/0\/2/)).toBeTruthy()
    act(() => setOnline(true))
    await settle(400)
    expect(setsOf("ex-bench")).toHaveLength(2)
  })
})

describe("targets and last session", () => {
  it("shows both, with the strongest set from last time", async () => {
    await startPushDay(pastBench(60, 8))
    expect(card("Bench Press").getByText("2 × 8 reps")).toBeTruthy()
    expect(card("Bench Press").getByText("60 kg × 8")).toBeTruthy()
    expect(card("Overhead Press").getByText("First time")).toBeTruthy()
  })

  it("still shows them for a workout started on another device", async () => {
    const tables = pastBench(60, 8)
    addWorkout(tables, { id: "open", startedAt: minutesAgo(5), sets: [{ weight: 65, reps: 8, done: true }] })
    await openHome(tables)
    await userEvent.click(screen.getByText("Continue"))
    expect(await card("Bench Press").findByText("60 kg × 8")).toBeTruthy()
  })
})

describe("rest timer", () => {
  it("follows you to other tabs, and can be adjusted or skipped", async () => {
    await startPushDay(pastBench(60, 8))
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 1 done"))
    await tap("Home")
    await screen.findByText("Hey, Test.")
    const left = () => { const [m, s] = screen.getByText(/^\d+:\d\d$/, { selector: ".text-xl" }).textContent!.split(":").map(Number); return m * 60 + s }
    const before = left()
    await tap("15 seconds more rest")
    expect(left() - before).toBeGreaterThanOrEqual(13)
    for (let i = 0; i < 8; i++) if (screen.queryByText("Resting")) await tap("15 seconds less rest")
    expect(screen.queryByText("Resting")).toBeNull()
  })
})

describe("finishing", () => {
  async function finish() {
    await userEvent.click(screen.getByText("Finish workout"))
    await userEvent.click(screen.getByText("Finish"))
    await screen.findByText("Workout saved")
  }

  it("sums up the session and the records it broke, then goes Home", async () => {
    await startPushDay(pastBench(60, 8))
    await userEvent.click(card("Bench Press").getAllByText("60")[0])
    await fill("Weight (kg)", "62.5")
    await tap("Save and tick set 2")
    await settle()
    await finish()
    expect(screen.getByText("Up from 60 kg × 8")).toBeTruthy()
    expect(screen.getByText("1 set, best 62.5 kg × 8")).toBeTruthy()
    await settle()
    expect(backend.tables.workouts.every((w) => w.ended_at != null)).toBe(true)
    await tap("Done")
    expect(await screen.findByText("Hey, Test.")).toBeTruthy()
  })

  it("doesn't call a repeat of your best a record", async () => {
    await startPushDay(pastBench(60, 8))
    await userEvent.click(card("Bench Press").getByLabelText("Mark set 2 done"))
    await settle()
    await finish()
    expect(screen.getByText("No new PRs this time.")).toBeTruthy()
  })

  it("compares with the earlier best even if opened mid-session on another device", async () => {
    const tables = pastBench(60, 8)
    addWorkout(tables, { id: "open", startedAt: minutesAgo(20), sets: [{ weight: 65, reps: 8, done: true }] })
    await openHome(tables)
    await userEvent.click(screen.getByText("Continue"))
    await screen.findByText("Finish workout")
    await settle()
    await finish()
    expect(screen.getByText("Up from 60 kg × 8")).toBeTruthy()
  })

  it("says so and lets you retry if the save is refused", async () => {
    await startPushDay()
    const real = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => init?.method === "PATCH"
      ? Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "Not allowed." }), { status: 403 }))
      : real(url, init))
    await userEvent.click(screen.getByText("Finish workout"))
    await userEvent.click(screen.getByText("Finish"))
    expect((await screen.findByRole("alert")).textContent).toContain("Not allowed.")
    vi.stubGlobal("fetch", real)
    await settle()
    await tap("Back to workout")
    expect(await screen.findByText("Finish workout")).toBeTruthy()
  })
})
