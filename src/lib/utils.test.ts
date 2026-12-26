import { describe, expect, it } from "vitest"
import { fmtElapsed, prExerciseIds, weekStreak } from "./utils"

describe("weekStreak", () => {
  const monday = new Date(2026, 11, 28, 9)
  const weeksBack = (n: number) => new Date(2026, 11, 30 - 7 * n, 18).toISOString()

  it("carries last week's streak until this week is over", () => {
    expect(weekStreak([weeksBack(1), weeksBack(2), weeksBack(3)], monday)).toBe(3)
  })
  it("adds this week once trained", () => {
    expect(weekStreak([new Date(2026, 11, 28, 7).toISOString(), weeksBack(1)], monday)).toBe(2)
  })
  it("ends after a full missed week", () => {
    expect(weekStreak([weeksBack(2), weeksBack(3)], monday)).toBe(0)
  })
  it("is 0 with no workouts", () => {
    expect(weekStreak([], monday)).toBe(0)
  })
})

it("fmtElapsed switches to hours past 60 minutes", () => {
  expect(fmtElapsed(0)).toBe("0:00")
  expect(fmtElapsed(3599)).toBe("59:59")
  expect(fmtElapsed(3600)).toBe("1:00:00")
  expect(fmtElapsed(7199)).toBe("1:59:59")
})

it("prExerciseIds matches records to their workout across timestamp formats", () => {
  const prs = [
    { exerciseId: "bench", date: "2026-12-20T07:00:00+00:00" },
    { exerciseId: "row", date: "2026-12-13T07:00:00+00:00" },
  ]
  expect([...prExerciseIds(prs, "2026-12-20T07:00:00.000Z")]).toEqual(["bench"])
})
