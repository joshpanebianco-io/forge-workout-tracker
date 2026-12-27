import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, fakeSession, minutesAgo, seedTables } from "./fixtures"
import type { FakePostgrest } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const tap = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }))
let backend: FakePostgrest
beforeEach(async () => {
  await freshDevice()
  const tables = seedTables()
  addWorkout(tables, {
    id: "past", startedAt: minutesAgo(3000), endedAt: minutesAgo(2940), durationMin: 60,
    sets: [{ weight: 60, reps: 8, done: true }],
  })
  addWorkout(tables, {
    id: "now", startedAt: minutesAgo(30),
    sets: [{ weight: 60, reps: 8, done: false }, { weight: 60, reps: 8, done: false }],
  })
  backend = installBackend(tables)
})
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

const openSets = () => backend.tables.sets
  .filter((s) => backend.tables.workout_exercises.find((we) => we.id === s.workout_exercise_id)?.workout_id === "now")
const ticked = () => openSets().map((s) => s.done)
const boxes = () => screen.getAllByLabelText(/^Mark set \d (not )?done$/)

async function open() {
  const app = await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  return app
}
async function openWorkout() {
  const app = await open()
  await userEvent.click(screen.getByText("Continue"))
  await screen.findByText("Finish workout")
  await settle()
  return app
}
const close = (app: { unmount: () => void }) => { app.unmount(); cleanup() }

type Reply = (url: string, init?: RequestInit) => Promise<Response> | undefined
function intercept(reply: Reply) {
  const real = globalThis.fetch
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => reply(String(url), init) ?? real(url, init))
  return () => { vi.stubGlobal("fetch", real) }
}
const isWrite = (init?: RequestInit) => !!init?.method && init.method !== "GET"
const never = () => new Promise<Response>(() => {})

function runOutSignIn() {
  localStorage.setItem("sb-fake-auth-token", JSON.stringify({
    ...fakeSession(), expires_at: Math.floor(Date.now() / 1000) - 60, expires_in: 3600,
  }))
}

describe("when the sign-in has run out and there's no signal", () => {
  it("opens straight away with everything saved on the device", async () => {
    close(await openWorkout())
    runOutSignIn()
    setOnline(false, { silent: true })
    const started = Date.now()
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await screen.findByText("Continue")
    expect(Date.now() - started).toBeLessThan(3000)
    expect(screen.getByRole("button", { name: "Start Push Day" })).toBeTruthy()
    await settle(500)
    expect(screen.getByText("Continue")).toBeTruthy()
  })

  it("stores a tick at once, and it's still there after closing the app", async () => {
    const app = await openWorkout()
    act(() => setOnline(false))
    runOutSignIn()
    await userEvent.click(boxes()[0])
    await settle()
    close(app)
    localStorage.setItem("sb-fake-auth-token", JSON.stringify(fakeSession()))
    setOnline(true, { silent: true })
    await openWorkout()
    await waitFor(() => expect(ticked()).toEqual([true, false]))
    expect(boxes().map((b) => b.getAttribute("aria-label"))).toEqual(["Mark set 1 not done", "Mark set 2 done"])
  })

  it("never sends or reads anything signed out", async () => {
    await open()
    const { supabase } = await import("@/lib/supabase")
    const before = backend.log.length
    const signedOut = `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`
    const write = await supabase.from("sets").update({ done: true }).eq("id", String(openSets()[0].id))
      .setHeader("Authorization", signedOut)
    const read = await supabase.from("workouts").select("id").retry(false).setHeader("Authorization", signedOut)
    expect(write.error?.message).toContain("sign-in not renewed")
    expect(read.error?.message).toContain("sign-in not renewed")
    expect(backend.log.length).toBe(before)
  })
})

describe("on a weak connection", () => {
  it("still saves a tick if the app is closed while it's sending", async () => {
    const app = await openWorkout()
    const restore = intercept((_, init) => (isWrite(init) ? never() : undefined))
    await userEvent.click(boxes()[0])
    await settle()
    close(app)
    restore()
    expect(ticked()).toEqual([false, false])
    await openWorkout()
    await waitFor(() => expect(ticked()).toEqual([true, false]))
    expect(boxes()[0].getAttribute("aria-label")).toBe("Mark set 1 not done")
  })

  it("shows what was saved here, not the server's older copy, until it's sent", async () => {
    const app = await openWorkout()
    intercept((_, init) => (isWrite(init) ? Promise.reject(new TypeError("Failed to fetch")) : undefined))
    await userEvent.click(boxes()[0])
    await settle()
    close(app)
    await openWorkout()
    await settle(500)
    expect(ticked()).toEqual([false, false])
    expect(boxes()[0].getAttribute("aria-label")).toBe("Mark set 1 not done")
  })

  it("doesn't make you wait for each save, and sends them in order later", async () => {
    await openWorkout()
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const real = globalThis.fetch
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (isWrite(init)) await gate
      return real(url, init)
    })
    await tap(/Add set/)
    await waitFor(() => expect(boxes()).toHaveLength(3), { timeout: 5500 })
    const started = Date.now()
    await tap(/Add set/)
    await waitFor(() => expect(boxes()).toHaveLength(4))
    expect(Date.now() - started).toBeLessThan(1500)
    await userEvent.click(boxes()[3])
    await settle()
    expect(openSets()).toHaveLength(2)
    release()
    await waitFor(() => expect(ticked()).toEqual([false, false, false, true]))
    expect(openSets().map((s) => s.set_number)).toEqual([1, 2, 3, 4])
  }, 15_000)

  it("starts a routine from the numbers saved here if looking them up takes too long", async () => {
    backend.tables.workouts = backend.tables.workouts.filter((w) => w.id !== "now")
    await open()
    await tap("Start Push Day")
    await screen.findByText("Finish workout")
    await settle()
    await tap("Workout options")
    await userEvent.click(screen.getByText(/Discard/))
    await userEvent.click(within(screen.getByText("Discard this workout?").closest<HTMLElement>("[role=alertdialog]")!).getByRole("button", { name: "Discard" }))
    await settle(300)
    await userEvent.click(screen.getAllByText("Home")[0])
    await screen.findByText("Hey, Test.")
    intercept((url, init) => (!isWrite(init) && /workout_exercises|personal_records/.test(url) ? never() : undefined))
    await tap("Start Push Day")
    await screen.findByText("Finish workout", {}, { timeout: 5500 })
    await settle()
    expect(screen.getAllByText("60").length).toBeGreaterThanOrEqual(2)
  }, 15_000)
})
