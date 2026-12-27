import { beforeEach, expect, it } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch } from "./harness"
import { addWorkout, minutesAgo, seedTables, USER_ID } from "./fixtures"

beforeEach(freshDevice)

it("offers delete only on exercises you created", async () => {
  const tables = seedTables()
  tables.exercises.push({ id: "ex-mine", name: "Band Row", muscle: "Back", equipment: "Cable", user_id: USER_ID })
  addWorkout(tables, { id: "open", startedAt: minutesAgo(5) })
  const backend = installBackend(tables)
  await launch((m) => <m.App />)
  await userEvent.click(await screen.findByText("Continue"))
  await userEvent.click(await screen.findByText("Add exercise"))
  await userEvent.type(await screen.findByPlaceholderText(/Search by name/), "row")

  expect(await screen.findByLabelText("Rename Seated Row")).toBeTruthy()
  expect(screen.queryByLabelText("Delete Seated Row")).toBeNull()

  await userEvent.click(screen.getByLabelText("Delete Band Row"))
  await userEvent.click(screen.getByRole("button", { name: "Delete" }))
  await waitFor(() => expect(backend.tables.exercises.map((e) => e.id)).not.toContain("ex-mine"))
  await act(() => new Promise<void>((r) => setTimeout(r, 100)))
  expect(screen.queryByText("Band Row")).toBeNull()
  expect(screen.getByText("Seated Row")).toBeTruthy()
})
