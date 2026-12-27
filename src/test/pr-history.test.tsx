import { beforeEach, expect, it } from "vitest"
import { act, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch } from "./harness"
import { addWorkout, seedTables } from "./fixtures"
import { addDays, startOfWeek } from "@/lib/utils"
import type { Tables } from "./fake-postgrest"

const settle = (ms = 150) => act(() => new Promise<void>((r) => setTimeout(r, ms)))
beforeEach(freshDevice)

const count = () => screen.getAllByText("PRs").map((l) => l.closest("p")?.parentElement?.querySelector("p.num")?.textContent).find(Boolean)

async function open(tables: Tables, tab: "home" | "stats") {
  installBackend(tables)
  await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  if (tab === "stats") {
    await userEvent.click(screen.getAllByRole("button", { name: "Stats" })[0])
    await userEvent.click(await screen.findByRole("button", { name: "3M" }, { timeout: 5000 }))
    await screen.findByText("in this range", { exact: false })
  }
  await settle()
}

// One bench session per entry, `daysBack` before this week began.
function benchHistory(lifts: [daysBack: number, weight: number][]) {
  const tables = seedTables()
  const week = startOfWeek(new Date())
  for (const [daysBack, weight] of lifts) {
    const at = addDays(week, -daysBack).toISOString()
    addWorkout(tables, {
      id: `d${daysBack}`, startedAt: at, endedAt: at, durationMin: 60,
      sets: [{ weight: weight - 10, reps: 5, done: true }, { weight, reps: 5, done: true }],
    })
  }
  return tables
}

it("keeps counting an earlier PR after it has been beaten", async () => {
  await open(benchHistory([[40, 100], [30, 100], [20, 110], [10, 105], [5, 120]]), "stats")
  expect(count()).toBe("3")
  expect(screen.getAllByText("Bench Press")).toHaveLength(3)
  expect(["120", "110", "100"].map((kg) => screen.getAllByText(kg).length)).toEqual([1, 1, 1])
  expect(screen.queryByText("105")).toBeNull()
})

it("counts last week's PR on Home even though this week beat it", async () => {
  await open(benchHistory([[9, 100], [5, 110], [0, 120]]), "home")
  const tile = screen.getAllByText("PRs").map((l) => l.closest("button")).find(Boolean)!
  expect(tile.textContent).toBe("01PRs")
})

it("shows eight, then all of them", async () => {
  await open(benchHistory(Array.from({ length: 11 }, (_, i) => [60 - i * 5, 100 + i])), "stats")
  expect(screen.getAllByText("Bench Press")).toHaveLength(8)
  await userEvent.click(screen.getByRole("button", { name: "Show all 11" }))
  expect(screen.getAllByText("Bench Press")).toHaveLength(11)
  expect(screen.queryByText(/Show all/)).toBeNull()
})
