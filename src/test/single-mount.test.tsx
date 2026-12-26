import { useEffect } from "react"
import { expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { DeviceFrame } from "@/components/DeviceFrame"
import { freshDevice, installBackend, launch } from "./harness"

it("mounts the app once inside the device frame", () => {
  let mounts = 0
  function Probe() {
    useEffect(() => { mounts++ }, [])
    return <p>probe</p>
  }
  render(<DeviceFrame><Probe /></DeviceFrame>)
  expect(mounts).toBe(1)
  expect(screen.getAllByText("probe")).toHaveLength(1)
})

it("issues each home-screen query once on a cold start", async () => {
  await freshDevice()
  const backend = installBackend()
  await launch((m) => <m.App />)
  await screen.findAllByText("Hey, Test.")
  await new Promise((r) => setTimeout(r, 200))
  const seen = new Map<string, number>()
  for (const r of backend.log) {
    const key = `${r.method} ${r.table} ${r.url.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<ts>")}`
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  console.log(`cold start: ${backend.log.length} requests, ${seen.size} distinct`)
  expect([...seen].filter(([, n]) => n > 1)).toEqual([])
})
