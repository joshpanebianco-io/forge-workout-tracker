import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch, type AppModules } from "./harness"
import type { FakePostgrest } from "./fake-postgrest"

// Mounts and unmounts the Workout screen the way switching tabs does.
function Tabs({ m }: { m: AppModules }) {
  const [tab, setTab] = useState("workout")
  const { user } = m.useAuth()
  if (!user) return null
  return (
    <>
      <button onClick={() => setTab("home")}>go home</button>
      <button onClick={() => setTab("workout")}>go workout</button>
      {tab === "workout" && <m.Workout />}
    </>
  )
}

const REAL_NAMES = ["Bench Press", "Overhead Press", "Triceps Pushdown"]

let backend: FakePostgrest
let placeholderSeen = false
const observer = new MutationObserver(() => {
  if (/Full Body/.test(document.body.textContent ?? "")) placeholderSeen = true
})
beforeEach(async () => {
  await freshDevice()
  backend = installBackend()
  placeholderSeen = false
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
})
afterEach(() => observer.disconnect())

async function startPushDay() {
  await userEvent.click(await screen.findByRole("button", { name: "Start Push Day" }))
  await screen.findByText("Finish workout")
}

describe("exercise names when starting a routine", () => {
  it("shows the real names straight away, without leaving the tab", async () => {
    await launch((m) => <Tabs m={m} />)
    await startPushDay()
    // Let the post-start refetch land: the server copy has the right names, so
    // if the screen is still wrong after this it stays wrong until a remount.
    await waitFor(() => expect(backend.tables.sets).toHaveLength(6))
    await new Promise((r) => setTimeout(r, 200))
    expect(screen.queryAllByText(/Full Body/)).toHaveLength(0)
    for (const name of REAL_NAMES) expect(screen.getByText(name)).toBeTruthy()
    // Not even for a moment before the refetch corrects it.
    expect(placeholderSeen).toBe(false)
  })

  it("shows the real names after leaving the tab and coming back", async () => {
    await launch((m) => <Tabs m={m} />)
    await startPushDay()
    await waitFor(() => expect(backend.tables.sets).toHaveLength(6))
    await userEvent.click(screen.getByText("go home"))
    await userEvent.click(screen.getByText("go workout"))
    for (const name of REAL_NAMES) expect(await screen.findByText(name)).toBeTruthy()
    expect(screen.queryAllByText(/Full Body/)).toHaveLength(0)
  })
})
