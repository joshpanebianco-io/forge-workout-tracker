import { describe, expect, it } from "vitest"
import { beats, fmtLift, summarise, topSet } from "./lifts"
import type { ExerciseLog } from "./types"

const log = (name: string, sets: [weight: number, reps: number, done?: boolean][]): ExerciseLog => ({
  id: `log-${name}`, position: 1,
  exercise: { id: name, name, muscle: "Chest", equipment: "Barbell" },
  sets: sets.map(([weight, reps, done = true], i) => ({ id: `${name}-${i}`, setNumber: i + 1, weight, reps, done })),
})

it("picks the strongest set, or the most reps without a weight", () => {
  expect(topSet([{ weight: 100, reps: 1 }, { weight: 90, reps: 8 }, { weight: 95, reps: 3 }])).toEqual({ weight: 90, reps: 8 })
  expect(topSet([{ weight: 0, reps: 9 }, { weight: 0, reps: 12 }])).toEqual({ weight: 0, reps: 12 })
  expect(topSet([])).toBeNull()
})

it("doesn't count matching a lift, or lifting nothing, as beating it", () => {
  expect(beats({ weight: 60, reps: 8 }, { weight: 60, reps: 8 })).toBe(false)
  expect(beats({ weight: 60, reps: 9 }, { weight: 60, reps: 8 })).toBe(true)
  expect(beats({ weight: 0, reps: 20 }, null)).toBe(false)
})

it("writes lifts with and without a weight", () => {
  expect(fmtLift({ weight: 62.5, reps: 8 })).toBe("62.5 kg × 8")
  expect(fmtLift({ weight: 0, reps: 12 })).toBe("12 reps")
})

describe("summarise", () => {
  it("counts ticked sets only and reports records over the previous best", () => {
    const s = summarise("Push", 48, [
      log("Bench", [[62.5, 8], [60, 8], [200, 5, false]]),
      log("Press", [[40, 10]]),
      log("Curl", [[20, 10, false]]),
    ], {
      Bench: { last: { weight: 55, reps: 8 }, best: { weight: 60, reps: 8 } },
      Press: { last: { weight: 40, reps: 10 }, best: { weight: 40, reps: 10 } },
    })
    expect([s.sets, s.reps, s.exercises.map((e) => e.name)]).toEqual([3, 26, ["Bench", "Press"]])
    expect(s.records).toEqual([
      { id: "log-Bench", name: "Bench", lift: expect.objectContaining({ weight: 62.5, reps: 8 }), previous: { weight: 60, reps: 8 } },
    ])
    expect(s.incomplete).toBe(false)
  })

  it("says so instead of guessing when an exercise's past is unknown", () => {
    const s = summarise("Push", 5, [log("Bench", [[60, 8]])], { Bench: { last: { weight: 50, reps: 8 } } })
    expect([s.records, s.incomplete]).toEqual([[], true])
  })
})
