import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, screen, waitFor } from "@testing-library/react"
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
    id: "now", startedAt: minutesAgo(30),
    sets: [{ weight: 60, reps: 8, done: false }, { weight: 60, reps: 8, done: false }],
  })
  backend = installBackend(tables)
})
afterEach(() => { vi.restoreAllMocks(); setOnline(true) })

const ticked = () => backend.tables.sets.map((s) => s.done)
const boxes = () => screen.getAllByLabelText(/^Mark set \d (not )?done$/)
const writes = () => backend.log.filter((r) => !["GET", "HEAD"].includes(r.method))
async function openWorkout() {
  const app = await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  await userEvent.click(screen.getByText("Continue"))
  await screen.findByText("Finish workout")
  await settle()
  return app
}
const queue = () => import("@/lib/mutation-queue")
function answerWrites(status: number, body: object) {
  const real = globalThis.fetch
  let count = 0
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") return real(url, init)
    count++
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  })
  return { count: () => count, stop: () => { vi.stubGlobal("fetch", real) } }
}
const signInAs = (id: string) => {
  const session = fakeSession()
  localStorage.setItem("sb-fake-auth-token", JSON.stringify({ ...session, user: { ...session.user, id } }))
}
const REFUSED = { code: "42501", message: "Not allowed." }

describe("changes made offline", () => {
  it.each([
    ["the server is down", 503, { message: "Service Unavailable" }],
    ["the sign-in has expired", 401, { code: "PGRST301", message: "JWT expired" }],
    ["there are too many requests", 429, { message: "Slow down" }],
  ])("are kept if %s on reconnecting, then sent without being asked", async (_, status, body) => {
    await openWorkout()
    act(() => setOnline(false))
    await userEvent.click(boxes()[0])
    await settle()
    await tap("Finish workout")
    await tap("Finish")
    await screen.findByText("Workout saved")
    await settle()
    const trouble = answerWrites(status, body)
    act(() => setOnline(true))
    await settle(400)
    expect(trouble.count()).toBe(1)
    expect(await (await queue()).getQueueLength()).toBe(3)
    trouble.stop()
    await waitFor(() => expect(backend.tables.workouts[0].ended_at).toBeTruthy(), { timeout: 4000 })
    expect(ticked()).toEqual([true, false])
    await waitFor(async () => expect(await (await queue()).getQueueLength()).toBe(0))
    expect(screen.queryByText(/saved$/)?.textContent).not.toMatch(/wasn't|weren't/)
  }, 15_000)

  it("say so while they still can't be sent", async () => {
    await openWorkout()
    await settle(600)
    const trouble = answerWrites(503, {})
    await userEvent.click(boxes()[0])
    await settle()
    expect(screen.queryByText(/still syncing/)).toBeNull()
    expect(await screen.findByText(/still syncing/, {}, { timeout: 4000 })).toBeTruthy()
    trouble.stop()
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
    act(() => { document.dispatchEvent(new Event("visibilitychange")) })
    await waitFor(() => expect(ticked()).toEqual([true, false]))
    await waitFor(() => expect(screen.queryByText(/still syncing/)).toBeNull())
  }, 15_000)

  it("wait for their own account, not whoever signs in next", async () => {
    const app = await openWorkout()
    act(() => setOnline(false))
    await userEvent.click(boxes()[0])
    await settle()
    app.unmount(); cleanup()

    signInAs("00000000-0000-4000-8000-000000000002")
    setOnline(true, { silent: true })
    const before = writes().length
    const other = await launch((m) => <m.App />)
    await settle(800)
    expect(writes().slice(before)).toEqual([])
    expect(await (await queue()).getQueueLength()).toBe(0)
    other.unmount(); cleanup()

    localStorage.setItem("sb-fake-auth-token", JSON.stringify(fakeSession()))
    await openWorkout()
    await waitFor(() => expect(ticked()).toEqual([true, false]))
  })

  it("are still sent if an older version stored them", async () => {
    const { idbSet } = await import("@/lib/idb")
    await idbSet("q:mutations:v1", [
      { id: "old", kind: "toggleSetDone", payload: { setId: backend.tables.sets[1].id, done: true }, createdAt: 1, attempts: 0 },
    ])
    await launch((m) => <m.App />)
    await waitFor(() => expect(ticked()).toEqual([false, true]))
  })
})

describe("a refused change", () => {
  it("is undone on the spot if you're still looking at it", async () => {
    await openWorkout()
    answerWrites(403, REFUSED)
    await userEvent.click(boxes()[0])
    await waitFor(() => expect(boxes()[0].getAttribute("aria-label")).toBe("Mark set 1 done"))
    expect(screen.queryByText("A change wasn't saved")).toBeNull()
    expect(await (await queue()).getQueueLength()).toBe(0)
  })

  it("is reported if it was sent later, until you've seen it, without blocking the rest", async () => {
    const app = await openWorkout()
    act(() => setOnline(false))
    await userEvent.click(boxes()[0])
    await userEvent.click(boxes()[1])
    await settle()
    const real = globalThis.fetch
    let first = true
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (init?.method !== "PATCH" || !first) return real(url, init)
      first = false
      return Promise.resolve(new Response(JSON.stringify(REFUSED), { status: 403 }))
    })
    act(() => setOnline(true))
    expect(await screen.findByText("A change wasn't saved")).toBeTruthy()
    expect(screen.getByText(/didn't accept ticking a set\./)).toBeTruthy()
    await waitFor(() => expect(ticked()).toEqual([false, true]))
    app.unmount(); cleanup()

    const again = await launch((m) => <m.App />)
    await screen.findByText("A change wasn't saved")
    await tap("OK")
    expect(screen.queryByText("A change wasn't saved")).toBeNull()
    await settle()
    again.unmount(); cleanup()
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await settle(300)
    expect(screen.queryByText("A change wasn't saved")).toBeNull()
  })
})

it("puts an open workout back to what's saved after a refusal", async () => {
  backend.tables.workouts = []
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  await tap("Start Push Day")
  await screen.findByText("Finish workout")
  await settle(300)
  for (const s of backend.tables.sets) s.weight_kg = 60
  await userEvent.click(screen.getAllByText("Home")[0])
  await screen.findByText("Hey, Test.")
  act(() => setOnline(false))
  await userEvent.click(screen.getByText("Continue"))
  await screen.findByText("Finish workout")
  await userEvent.click(screen.getAllByRole("button", { name: "Delete set 1" })[0])
  await settle()
  const left = boxes().length
  const trouble = answerWrites(403, REFUSED)
  act(() => setOnline(true))
  await screen.findByText("A change wasn't saved")
  trouble.stop()
  await settle(300)
  await tap("OK")
  await waitFor(() => expect(boxes()).toHaveLength(left + 1))
  await settle()
  expect(backend.tables.workouts).toHaveLength(1)
  expect(screen.getByText("Finish workout")).toBeTruthy()
})

describe("saving normally", () => {
  it("keeps the last of two quick taps, even if the first is slow", async () => {
    await openWorkout()
    const release = backend.hold((r) => r.method === "PATCH" && !!r.body?.includes("true"))
    await userEvent.click(boxes()[0])
    await userEvent.click(boxes()[0])
    await settle()
    release()
    await waitFor(async () => expect(await (await queue()).getQueueLength()).toBe(0))
    expect(ticked()).toEqual([false, false])
    expect(boxes()[0].getAttribute("aria-label")).toBe("Mark set 1 done")
  })

  it("doesn't reload anything after a tick", async () => {
    await openWorkout()
    await settle(600)
    const before = backend.log.length
    await userEvent.click(boxes()[0])
    await settle(400)
    expect(backend.log.slice(before).map((r) => r.method)).toEqual(["PATCH"])
  })

  it("creates a routine once, even if it's sent twice", async () => {
    await launch((m) => <m.App />)
    await screen.findByText("Hey, Test.")
    await settle(600)
    const { createRoutine } = await import("@/lib/api")
    const real = globalThis.fetch
    let lost = false
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await real(url, init)
      if (lost || init?.method !== "POST" || !String(url).includes("/routine_exercises")) return res
      lost = true
      throw new TypeError("Failed to fetch")
    })
    await act(() => createRoutine(fakeSession().user.id, {
      name: "Pull Day", color: "blue", exercises: [{ exerciseId: "ex-row", sets: 3, targetReps: "8" }],
    }).then(() => {}))
    await waitFor(async () => expect(await (await queue()).getQueueLength()).toBe(0), { timeout: 4000 })
    const made = backend.tables.routines.filter((r) => r.name === "Pull Day")
    expect(made).toHaveLength(1)
    expect(backend.tables.routine_exercises.filter((r) => r.routine_id === made[0].id)).toHaveLength(1)
    expect((await queue()).getRefusedChanges()).toEqual([])
  }, 10_000)
})
