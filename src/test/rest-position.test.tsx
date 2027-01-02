import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, fireEvent, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch } from "./harness"

const ROOM = 700
const BAR = 60
const grip = (to: "top" | "bottom") => screen.queryByRole("button", { name: `Move rest timer to the ${to}` })

beforeEach(async () => {
  await freshDevice()
  installBackend()
})
afterEach(() => { vi.restoreAllMocks() })

async function openResting() {
  localStorage.setItem("forge.session.v1", JSON.stringify({
    restEndsAt: Date.now() + 90_000, restDurationMs: 90_000, restNotified: false,
  }))
  const app = await launch((m) => <m.App />)
  await screen.findByText("Resting")
  return app
}

// jsdom has no layout, so the sizes the drag goes by are filled in here.
function layOut() {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(ROOM)
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(BAR)
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get")
    .mockImplementation(() => localStorage.getItem("forge.rest-position") === "top" ? 0 : ROOM - BAR)
}

async function drag(
  name: string,
  by: number,
  { pauseMs = 120, end = "pointerUp" }: { pauseMs?: number; end?: "pointerUp" | "pointerCancel" } = {},
) {
  const button = screen.getByRole("button", { name })
  const at = (y: number) => ({ clientY: 1000 + y, pointerId: 1, isPrimary: true, button: 0 })
  fireEvent.pointerDown(button, at(0))
  for (let i = 1; i <= 4; i++) fireEvent.pointerMove(window, at((by * i) / 4))
  await act(() => new Promise<void>((r) => setTimeout(r, pauseMs)))
  fireEvent[end](window, at(by))
  fireEvent.click(button)
}

it("moves from the dots, and stays there the next time the app is opened", async () => {
  const first = await openResting()
  await userEvent.click(grip("top")!)
  expect(grip("bottom")).toBeTruthy()
  first.unmount()
  await openResting()
  expect(grip("bottom")).toBeTruthy()
  await userEvent.click(grip("bottom")!)
  expect(grip("top")).toBeTruthy()
})

it("goes to whichever end it's dropped nearer to", async () => {
  await openResting()
  layOut()
  await drag("Back to workout", -250)
  expect(grip("top")).toBeTruthy()
  await drag("Back to workout", -400)
  expect(grip("bottom")).toBeTruthy()
  await drag("Back to workout", 400)
  expect(grip("top")).toBeTruthy()
})

it("can be flicked, without going all the way", async () => {
  await openResting()
  layOut()
  await drag("Back to workout", -100, { pauseMs: 0 })
  expect(grip("bottom")).toBeTruthy()
})

it("goes back if the drag is interrupted", async () => {
  await openResting()
  layOut()
  await drag("Back to workout", -500, { end: "pointerCancel" })
  expect(grip("top")).toBeTruthy()
})

it("doesn't press the button it was dragged by, but still takes taps", async () => {
  await openResting()
  layOut()
  await drag("Skip rest", -400)
  expect(screen.getByText("Resting")).toBeTruthy()
  await drag("Skip rest", 3)
  expect(screen.queryByText("Resting")).toBeNull()
})
