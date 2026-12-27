import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, cleanup, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, setOnline } from "./harness"
import { addWorkout, seedTables } from "./fixtures"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
const setClock = (y: number, m: number, d: number, h = 10) =>
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(y, m - 1, d, h) })
const comeBackToApp = async () => {
  act(() => { document.dispatchEvent(new Event("visibilitychange")) })
  await settle()
}

// Trained every Wednesday from 2 Dec to 30 Dec 2026, for an hour.
function december() {
  const tables = seedTables()
  for (const d of [2, 9, 16, 23, 30]) {
    const at = new Date(2026, 11, d, 18)
    addWorkout(tables, {
      id: `dec-${d}`, startedAt: at.toISOString(), durationMin: 60,
      endedAt: new Date(at.getTime() + 3_600_000).toISOString(),
    })
  }
  return tables
}
async function openHome(tables = december()) {
  const backend = installBackend(tables)
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle()
  return backend
}
const tab = async (name: string) => { await userEvent.click(screen.getByRole("button", { name })); await settle() }
const streak = () => screen.getByText(/^weeks?$/).previousElementSibling?.textContent
const tile = (label: string) => screen.getAllByText(label).at(-1)!.parentElement!
const count = (label: string) => tile(label).querySelector("p.num")?.textContent

beforeEach(async () => { setClock(2027, 1, 1); await freshDevice() })
afterEach(() => { vi.useRealTimers(); setOnline(true) })

it("keeps the streak and this week's workouts on New Year's Day", async () => {
  await openHome()
  expect(streak()).toBe("5")
  expect(count("Workouts")).toBe("1")
  expect(screen.getByText("Keep it up.")).toBeTruthy()
})

it("starts this year's stats afresh and still shows the past 12 months", async () => {
  await openHome()
  await tab("Stats")
  await userEvent.click(await screen.findByRole("button", { name: "YTD" }, { timeout: 5000 }))
  expect(await screen.findByText("No workouts yet this year")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "1Y" }))
  await settle()
  expect(count("Workouts")).toBe("5")
  // Five workouts in the 4.2 weeks since the first, not spread over 52.
  expect(within(tile("Workouts")).getByText("1.2 / wk avg")).toBeTruthy()
})

it("moves on when the app was left open into a new week", async () => {
  setClock(2027, 1, 3)
  await openHome()
  expect(count("Workouts")).toBe("1")
  setClock(2027, 1, 4)
  await comeBackToApp()
  expect(count("Workouts")).toBe("0")
  expect(streak()).toBe("5")
  expect(screen.getByText("Train this week to keep it going.")).toBeTruthy()
})

it("loads what was logged elsewhere when reopened on a new day", async () => {
  setClock(2027, 1, 3)
  const backend = await openHome()
  setClock(2027, 1, 4)
  addWorkout(backend.tables, {
    id: "jan-4", startedAt: new Date(2027, 0, 4, 7).toISOString(), durationMin: 60,
    endedAt: new Date(2027, 0, 4, 8).toISOString(),
  })
  await comeBackToApp()
  expect(count("Workouts")).toBe("1")
  expect(streak()).toBe("6")
})

it("shows the new week in History after being left open", async () => {
  setClock(2027, 1, 3)
  await openHome()
  await tab("History")
  await screen.findByText("Push Day")
  setClock(2027, 1, 4)
  await comeBackToApp()
  expect(await screen.findByText("No workouts logged this week yet.")).toBeTruthy()
  await userEvent.click(screen.getByLabelText("Previous week"))
  expect(await screen.findByText("Push Day")).toBeTruthy()
})

it("doesn't call last week this week when opened offline", async () => {
  setClock(2027, 1, 3)
  await openHome()
  cleanup()
  setClock(2027, 1, 5)
  setOnline(false, { silent: true })
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle(300)
  expect(count("Workouts")).toBe("0")
  expect(streak()).toBe("5")
})

it("keeps the streak when the stats can't be loaded", async () => {
  await openHome()
  cleanup()
  const working = globalThis.fetch
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("/workouts?") ? new Response('{"message":"busy"}', { status: 500 }) : working(input, init))
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  await settle(300)
  expect(streak()).toBe("5")
})

it("marks December workouts on January's calendar", async () => {
  await openHome()
  await tab("History")
  await userEvent.click(await screen.findByText("This week", {}, { timeout: 5000 }))
  await settle()
  expect(screen.getByText("January 2027")).toBeTruthy()
  const [dec30] = screen.getAllByRole("button", { name: "30" })
  expect(dec30.querySelector(".bg-primary")).toBeTruthy()
})
