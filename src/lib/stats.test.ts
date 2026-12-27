import { describe, expect, it } from "vitest"
import { historyStatsAsOf, periodStart, statsAsOf, weeksCovered, type Stats } from "./stats"
import { addMonths, formatWeekRange, relativeDay, shortDate, weekStreak } from "./utils"

const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h)
const newYearsDay = day(2027, 1, 1)
const saved: Stats = {
  week: "2026-12-28",
  thisWeek: { workouts: 3, sets: 40, minutes: 180, prCount: 1 },
  lastWeek: { workouts: 5, sets: 70, minutes: 300, prCount: 2 },
  streak: 34, totalWorkouts: 167,
}

describe("the week streak over New Year", () => {
  const mondays = [day(2026, 12, 14), day(2026, 12, 21), day(2026, 12, 28)].map((d) => d.toISOString())
  it("treats 28 Dec to 3 Jan as one week", () => {
    expect(weekStreak(mondays, newYearsDay)).toBe(3)
    expect(weekStreak([...mondays, day(2027, 1, 2).toISOString()], day(2027, 1, 3, 23))).toBe(3)
  })
  it("carries on into January", () => {
    expect(weekStreak(mondays, day(2027, 1, 4))).toBe(3)
    expect(weekStreak([...mondays, day(2027, 1, 5).toISOString()], day(2027, 1, 6))).toBe(4)
  })
  it("ends if the first full week of January is missed", () => {
    expect(weekStreak(mondays, day(2027, 1, 11))).toBe(0)
  })
})

describe("numbers saved in an earlier week", () => {
  it("are left alone until the week ends, New Year's Day included", () => {
    expect(statsAsOf(saved, newYearsDay)).toBe(saved)
  })
  it("become last week's on Monday, keeping the streak", () => {
    const now = statsAsOf(saved, day(2027, 1, 4))
    expect(now.thisWeek.workouts).toBe(0)
    expect(now.lastWeek).toEqual(saved.thisWeek)
    expect(now.streak).toBe(34)
    expect(now.totalWorkouts).toBe(167)
  })
  it("drop the streak once a whole week has been missed", () => {
    expect(statsAsOf(saved, day(2027, 1, 11)).streak).toBe(0)
    expect(statsAsOf({ ...saved, thisWeek: { ...saved.thisWeek, workouts: 0 } }, day(2027, 1, 4)).streak).toBe(0)
  })
  it("restart the month count", () => {
    const december = { month: "2026-12", monthCount: 22, avgHoursPerWeek: 5 }
    expect(historyStatsAsOf(december, day(2026, 12, 31)).monthCount).toBe(22)
    expect(historyStatsAsOf(december, newYearsDay)).toMatchObject({ monthCount: 0, avgHoursPerWeek: 5 })
  })
})

describe("ranges", () => {
  it("start on the right day", () => {
    const newYearsEve = day(2026, 12, 31)
    expect(periodStart("1M", newYearsEve)).toEqual(day(2026, 11, 30, 0))
    expect(periodStart("6M", newYearsEve)).toEqual(day(2026, 6, 30, 0))
    expect(periodStart("YTD", newYearsEve)).toEqual(day(2026, 1, 1, 0))
    expect(periodStart("YTD", newYearsDay)).toEqual(day(2027, 1, 1, 0))
    expect(periodStart("1Y", newYearsDay)).toEqual(day(2026, 1, 1, 0))
    expect(periodStart("1W", newYearsDay)).toEqual(day(2026, 12, 28, 0))
    expect(addMonths(day(2027, 1, 31), 1)).toEqual(day(2027, 2, 28))
  })
  it("average over weeks actually trained in", () => {
    expect(weeksCovered(day(2027, 1, 1, 0), day(2026, 5, 15), day(2027, 1, 3))).toBe(1)
    expect(weeksCovered(day(2027, 1, 1, 0), day(2026, 5, 15), day(2027, 1, 15, 0))).toBeCloseTo(2)
    expect(weeksCovered(day(2026, 1, 1, 0), day(2026, 12, 4, 0), day(2027, 1, 1, 0))).toBeCloseTo(4)
    expect(weeksCovered(day(2026, 1, 1, 0), null, day(2026, 1, 2))).toBe(1)
  })
})

describe("dates from another year", () => {
  it("say which year", () => {
    expect(shortDate(day(2026, 12, 30), newYearsDay)).toContain("2026")
    expect(shortDate(day(2027, 1, 4), newYearsDay)).not.toContain("2027")
    expect(formatWeekRange(day(2026, 12, 14, 0), newYearsDay)).toContain("2026")
    expect(formatWeekRange(day(2026, 12, 28, 0), newYearsDay)).not.toMatch(/202/)
  })
  it("count in years after twelve months", () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000)
    expect(relativeDay(ago(300))).toBe("10mo ago")
    expect(relativeDay(ago(400))).toBe("1y ago")
  })
})
