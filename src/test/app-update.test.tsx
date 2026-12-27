import * as React from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { freshDevice, installBackend, launch } from "./harness"
import { APP_VERSION } from "@/lib/version"
import page from "../../index.html?raw"

const KEY = "forge.updating-from"
const install = vi.fn()
let newVersionReady: () => void
beforeEach(async () => {
  await freshDevice()
  installBackend()
  install.mockReset()
  vi.doMock("virtual:pwa-register/react", () => ({
    useRegisterSW() {
      const refresh = React.useState(false)
      newVersionReady = () => refresh[1](true)
      return { needRefresh: refresh, updateServiceWorker: install }
    },
  }))
})
afterEach(() => vi.doUnmock("virtual:pwa-register/react"))

async function openApp() {
  const app = await launch((m) => <m.App />)
  await screen.findByText("Hey, Test.")
  return app
}
const tap = (name: string) => userEvent.click(screen.getByRole("button", { name }))

it("shows it's updating, then confirms once on the new version", async () => {
  const old = await openApp()
  act(() => newVersionReady())
  await tap("Reload now")
  expect(screen.getByText("Updating Forge")).toBeTruthy()
  expect(screen.queryByText("Later")).toBeNull()
  // The page shows a copy of this while it reloads; a difference is a flicker.
  expect(new DOMParser().parseFromString(page, "text/html").getElementById("updating")!.innerHTML)
    .toBe(screen.getByRole("alertdialog").parentElement!.outerHTML)
  await waitFor(() => expect(install).toHaveBeenCalledOnce())
  expect(localStorage.getItem(KEY)).toBe(APP_VERSION)

  old.unmount()
  localStorage.setItem(KEY, "1.0.0")
  document.body.insertAdjacentHTML("beforeend", '<div id="updating"></div>')
  const updated = await openApp()
  expect(document.getElementById("updating")).toBeNull()
  expect(screen.getByText("Updating Forge")).toBeTruthy()
  expect(await screen.findByText("Forge is updated")).toBeTruthy()
  expect(screen.getByText(`You're now on version ${APP_VERSION}.`)).toBeTruthy()
  await tap("OK")
  expect(screen.queryByText("Forge is updated")).toBeNull()

  updated.unmount()
  await openApp()
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

it("doesn't claim an update that didn't happen", async () => {
  localStorage.setItem(KEY, APP_VERSION)
  document.body.insertAdjacentHTML("beforeend", '<div id="updating"></div>')
  await openApp()
  expect(document.getElementById("updating")).toBeNull()
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(localStorage.getItem(KEY)).toBeNull()
})

it("says nothing about it if you choose Later", async () => {
  await openApp()
  act(() => newVersionReady())
  await tap("Later")
  expect(screen.queryByRole("alertdialog")).toBeNull()
  expect(install).not.toHaveBeenCalled()
  expect(localStorage.getItem(KEY)).toBeNull()
})
