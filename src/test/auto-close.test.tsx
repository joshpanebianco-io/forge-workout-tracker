import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, minutesAgo, seedTables } from "./fixtures"
import type { FakePostgrest } from "./fake-postgrest"

const TWO_HOURS = 120 * 60_000
const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

function openWorkout(startedAt: string, sets?: { weight: number; reps: number; done: boolean }[]) {
  const tables = seedTables()
  addWorkout(tables, { id: "w-open", startedAt, sets })
  return installBackend(tables)
}
const row = (b: FakePostgrest) => b.tables.workouts.find((w) => w.id === "w-open")!
const endOffset = (b: FakePostgrest) =>
  new Date(row(b).ended_at as string).getTime() - new Date(row(b).started_at as string).getTime()

function jumpAhead(minutes: number) {
  const real = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => real() + minutes * 60_000)
}

beforeEach(freshDevice)
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

describe("auto-close at 2 hours", () => {
  it("saves a forgotten workout on next open, ending at the 2-hour mark", async () => {
    const backend = openWorkout(minutesAgo(14 * 60))
    await launch((m) => <m.App />)
    await screen.findByText("Workout auto-saved")
    expect(screen.getByText(/saved to History with 1 set\./)).toBeTruthy()
    await waitFor(() => expect(row(backend).ended_at).not.toBeNull())
    expect(row(backend).duration_min).toBe(120)
    expect(endOffset(backend)).toBe(TWO_HOURS)
    await userEvent.click(screen.getByText("OK"))
    expect(screen.queryByText("Workout auto-saved")).toBeNull()
    expect(screen.queryByText("Continue")).toBeNull()
  })

  it("closes the session on screen the moment it crosses 2 hours", async () => {
    const backend = openWorkout(new Date(Date.now() - TWO_HOURS + 1500).toISOString())
    await launch((m) => <m.App />)
    await userEvent.click(await screen.findByText("Continue"))
    expect(await screen.findByText("Finish workout")).toBeTruthy()
    expect(row(backend).ended_at).toBeNull()
    await screen.findByText("Workout auto-saved", {}, { timeout: 4000 })
    expect(screen.queryByText("Finish workout")).toBeNull()
    expect(endOffset(backend)).toBe(TWO_HOURS)
  })

  it("closes on return when the limit passed while the app was in the background", async () => {
    const backend = openWorkout(minutesAgo(100))
    await launch((m) => <m.App />)
    await screen.findByText("Continue")
    await settle()
    jumpAhead(45)
    await settle()
    expect(row(backend).ended_at).toBeNull()
    document.dispatchEvent(new Event("visibilitychange"))
    await screen.findByText("Workout auto-saved")
    expect(endOffset(backend)).toBe(TWO_HOURS)
  })

  it("leaves a session under 2 hours alone, warning only in the last 10 minutes", async () => {
    const backend = openWorkout(minutesAgo(115))
    await launch((m) => <m.App />)
    await userEvent.click(await screen.findByText("Continue"))
    expect((await screen.findByText(/Auto-saves/)).textContent).toMatch(/Auto-saves at 2 hours · 5 min left/)
    expect(screen.getByText(/^1:55:\d\d$/)).toBeTruthy()
    expect(row(backend).ended_at).toBeNull()
  })

  it("shows no warning earlier in the session", async () => {
    openWorkout(minutesAgo(60))
    await launch((m) => <m.App />)
    await userEvent.click(await screen.findByText("Continue"))
    await screen.findByText("Finish workout")
    expect(screen.queryByText(/Auto-saves/)).toBeNull()
  })

  it("closes offline and syncs the correct end time on reconnect", async () => {
    const backend = openWorkout(minutesAgo(100))
    const first = await launch((m) => <m.App />)
    await screen.findByText("Continue")
    await settle()
    first.unmount()

    setOnline(false)
    jumpAhead(60)
    await launch((m) => <m.App />)
    await screen.findByText("Workout auto-saved")
    expect(row(backend).ended_at).toBeNull()
    act(() => setOnline(true))
    await waitFor(() => expect(row(backend).ended_at).not.toBeNull())
    expect(endOffset(backend)).toBe(TWO_HOURS)
    expect(row(backend).duration_min).toBe(120)
  })

  it("respects a finish made on another device that this one hasn't seen", async () => {
    const backend = openWorkout(minutesAgo(100))
    const first = await launch((m) => <m.App />)
    await screen.findByText("Continue")
    await settle()
    first.unmount()

    Object.assign(row(backend), { ended_at: minutesAgo(25), duration_min: 75 })
    jumpAhead(60)
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await waitFor(() => expect(screen.queryByText("Continue")).toBeNull())
    await settle()
    expect(screen.queryByText(/Workout auto-/)).toBeNull()
    expect(row(backend).duration_min).toBe(75)
  })

  it("respects a finish made offline that hasn't synced yet", async () => {
    const backend = openWorkout(minutesAgo(45))
    const first = await launch((m) => <m.App />)
    await userEvent.click(await screen.findByText("Continue"))
    await screen.findByText("Finish workout")
    await settle()
    act(() => setOnline(false))
    await userEvent.click(screen.getByText("Finish workout"))
    await userEvent.click(screen.getByText("Finish"))
    await screen.findByText("Workout saved")
    await settle()
    first.unmount()

    setOnline(true, { silent: true })
    expect(row(backend).ended_at).toBeNull()
    jumpAhead(3 * 60)
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await waitFor(() => expect(row(backend).ended_at).not.toBeNull())
    await settle(400)
    expect(screen.queryByText(/Workout auto-/)).toBeNull()
    expect(row(backend).duration_min).toBe(45)
  })

  it("never overwrites a finish that lands while it is closing", async () => {
    const backend = openWorkout(minutesAgo(180))
    const release = backend.hold((r) => r.method === "GET" && r.url.includes("select=id%2Cended_at"))
    await launch((m) => <m.App />)
    await waitFor(() => expect(backend.log.some((r) => r.url.includes("select=id,ended_at"))).toBe(true))
    Object.assign(row(backend), { ended_at: minutesAgo(100), duration_min: 80 })
    release()
    await waitFor(() => expect(backend.count("PATCH", "workouts")).toBe(1))
    await settle()
    expect(row(backend).duration_min).toBe(80)
  })

  it("asks what to do when nothing was ticked off, and can delete it", async () => {
    const backend = openWorkout(minutesAgo(200), [{ weight: 60, reps: 8, done: false }])
    await launch((m) => <m.App />)
    await screen.findByText("Workout auto-closed")
    await waitFor(() => expect(row(backend).ended_at).not.toBeNull())
    await userEvent.click(screen.getByText("Delete"))
    await waitFor(() => expect(backend.tables.workouts).toHaveLength(0))
  })

  it("keeps an empty session in History when asked to", async () => {
    const backend = openWorkout(minutesAgo(200), [{ weight: 60, reps: 8, done: false }])
    await launch((m) => <m.App />)
    await screen.findByText("Workout auto-closed")
    await userEvent.click(screen.getByText("Keep"))
    expect(screen.queryByText("Workout auto-closed")).toBeNull()
    await waitFor(() => expect(row(backend).duration_min).toBe(120))
  })
})
