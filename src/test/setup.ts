import "fake-indexeddb/auto"
import { afterEach, beforeEach, vi } from "vitest"
import { cleanup } from "@testing-library/react"

vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
}))

beforeEach(() => {
  // Fail closed: a test that forgets to install a backend must never fall
  // through to a real network call.
  vi.stubGlobal("fetch", () => { throw new Error("No fake backend installed") })
})

afterEach(() => { cleanup() })
