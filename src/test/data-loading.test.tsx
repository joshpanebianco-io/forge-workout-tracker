import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, type AppModules } from "./harness"
import { addWorkout, minutesAgo, seedTables, USER_ID } from "./fixtures"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const DAY = 24 * 60

beforeEach(freshDevice)
afterEach(() => { vi.restoreAllMocks() })

async function openTab(name: string, waitForText: string | RegExp) {
  await userEvent.click(await screen.findByRole("button", { name }))
  await screen.findAllByText(waitForText)
  await settle()
}

describe("switching tabs", () => {
  async function tour() {
    const tables = seedTables()
    addWorkout(tables, { id: "w1", title: "Leg Day", startedAt: minutesAgo(3 * DAY), endedAt: minutesAgo(3 * DAY - 60), durationMin: 60 })
    const backend = installBackend(tables)
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await settle()
    await openTab("History", "Past sessions")
    await openTab("Home", "Hey, Test.")
    return backend
  }

  it("reuses what was just loaded", async () => {
    const backend = await tour()
    const before = backend.log.length
    await openTab("History", "Past sessions")
    await openTab("Home", "Hey, Test.")
    expect(backend.log.slice(before).map((r) => r.table)).toEqual([])
  })

  it("loads again once a minute has passed", async () => {
    const backend = await tour()
    const real = Date.now.bind(Date)
    vi.spyOn(Date, "now").mockImplementation(() => real() + 61_000)
    const before = backend.log.length
    await openTab("History", "Past sessions")
    expect(backend.log.length).toBeGreaterThan(before)
  })

  it("shows the right week when stepping back and forth in History", async () => {
    const tables = seedTables()
    addWorkout(tables, { id: "now", title: "This Week Session", startedAt: minutesAgo(1), endedAt: minutesAgo(0), durationMin: 1 })
    addWorkout(tables, { id: "then", title: "Last Week Session", startedAt: minutesAgo(7 * DAY), endedAt: minutesAgo(7 * DAY - 60), durationMin: 60 })
    const backend = installBackend(tables)
    await launch((m) => <m.App />)
    await openTab("History", "This Week Session")
    await userEvent.click(screen.getByLabelText("Previous week"))
    await screen.findByText("Last Week Session")
    await settle()
    const before = backend.log.length
    await userEvent.click(screen.getByLabelText("Next week"))
    expect(screen.getByText("This Week Session")).toBeTruthy()
    expect(screen.queryByText("Last Week Session")).toBeNull()
    await settle()
    expect(screen.getByText("This Week Session")).toBeTruthy()
    expect(backend.log.length).toBe(before)
  })

  it("loads again straight away after a workout is logged", async () => {
    const backend = await tour()
    await openTab("Workout", "Pick a routine")
    await userEvent.click(screen.getByRole("button", { name: "Start Push Day" }))
    await userEvent.click(await screen.findByText("Finish workout"))
    await userEvent.click(screen.getByText("Finish"))
    await screen.findByText("Workout saved")
    await settle()
    const before = backend.log.length
    await openTab("History", "Past sessions")
    expect(backend.log.slice(before).filter((r) => r.method === "GET").map((r) => r.table)).toContain("workouts")
    expect(backend.tables.workouts).toHaveLength(2)
  })
})

function Probe({ m }: { m: AppModules }) {
  const { user } = m.useAuth()
  return user ? <Loaded m={m} /> : null
}
function Loaded({ m }: { m: AppModules }) {
  const trained = m.api.useTrainedExercises()
  const stats = m.api.useStats()
  if (trained.loading || stats.loading) return <p>loading</p>
  return (
    <>
      <p data-testid="trained">{trained.data.map((t) => `${t.name}=${t.sessionCount}`).sort().join(",")}</p>
      <p data-testid="streak">{stats.data.streak}</p>
    </>
  )
}

describe("histories past the server's 1,000-row cap", () => {
  it("counts every session, and only those with a completed set", async () => {
    const tables = seedTables()
    for (let i = 0; i < 1300; i++) {
      addWorkout(tables, {
        id: `w${String(i).padStart(4, "0")}`, startedAt: minutesAgo((i + 1) * 60), endedAt: minutesAgo((i + 1) * 60 - 30), durationMin: 30,
        exerciseId: i === 0 ? "ex-row" : "ex-bench",
        sets: [{ weight: 50, reps: 5, done: i !== 1 }, { weight: 50, reps: 5, done: i !== 1 }],
      })
    }
    const backend = installBackend(tables)
    await launch((m) => <Probe m={m} />)
    expect((await screen.findByTestId("trained")).textContent).toBe("Bench Press=1298,Seated Row=1")
    expect(backend.count("GET", "workout_exercises")).toBe(2)
  })

  it("keeps counting a week streak beyond 200 workouts", async () => {
    const tables = seedTables()
    for (let i = 0; i < 350; i++) {
      addWorkout(tables, { id: `w${i}`, startedAt: minutesAgo(i * DAY + 1), endedAt: minutesAgo(i * DAY), durationMin: 30 })
    }
    installBackend(tables)
    await launch((m) => <Probe m={m} />)
    expect(Number((await screen.findByTestId("streak")).textContent)).toBeGreaterThanOrEqual(50)
  })
})

describe("last-session weights when starting a routine", () => {
  async function startWith(tables: ReturnType<typeof seedTables>) {
    const backend = installBackend(tables)
    const { modules } = await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await settle()
    const before = backend.log.length
    await act(() => modules.api.startWorkoutFromRoutine("rt-push", USER_ID).then(() => {}))
    const open = backend.tables.workouts.find((w) => w.ended_at == null)!
    const weights = Object.fromEntries(backend.tables.workout_exercises
      .filter((we) => we.workout_id === open.id)
      .map((we) => [we.exercise_id, backend.tables.sets.filter((s) => s.workout_exercise_id === we.id).map((s) => s.weight_kg)]))
    return { weights, lookups: backend.log.slice(before).filter((r) => r.method === "GET" && r.table === "workout_exercises").length }
  }
  const past = (tables: ReturnType<typeof seedTables>, id: string, daysAgo: number, exerciseId: string, weight: number, done = true) =>
    addWorkout(tables, { id, startedAt: minutesAgo(daysAgo * DAY), endedAt: minutesAgo(daysAgo * DAY - 60), durationMin: 60, exerciseId, sets: [{ weight, reps: 5, done }] })

  it("uses the most recent session that has completed sets", async () => {
    const tables = seedTables()
    past(tables, "old", 9, "ex-bench", 80)
    past(tables, "recent", 4, "ex-bench", 90)
    past(tables, "abandoned", 2, "ex-bench", 200, false)
    const { weights, lookups } = await startWith(tables)
    expect(weights["ex-bench"]).toEqual([90, 90])
    expect(weights["ex-ohp"]).toEqual([0, 0])
    expect(lookups).toBe(1)
  })

  it("still finds an exercise last trained long before the others", async () => {
    const tables = seedTables()
    for (let i = 1; i <= 60; i++) past(tables, `b${i}`, i, "ex-bench", 100)
    past(tables, "ages-ago", 300, "ex-ohp", 45)
    const { weights, lookups } = await startWith(tables)
    expect(weights["ex-bench"]).toEqual([100, 100])
    expect(weights["ex-ohp"]).toEqual([45, 45])
    expect(lookups).toBe(2)
  })
})
