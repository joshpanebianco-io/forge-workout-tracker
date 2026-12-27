import { addDays, addMonths, localDayKey, localMonthKey, startOfDay, startOfWeek } from "./utils"

export type WeekTotals = { workouts: number; sets: number; minutes: number; prCount: number }

export type Stats = {
  // Which week and month the numbers were counted for. Missing on entries
  // saved by versions before 1.1.31.
  week?: string
  thisWeek: WeekTotals
  lastWeek: WeekTotals
  streak: number
  totalWorkouts: number
}

export type HistoryStats = {
  month?: string
  monthCount: number
  avgHoursPerWeek: number
}

export type TrendsPeriod = "1W" | "1M" | "3M" | "6M" | "YTD" | "1Y" | "ALL"

const NOTHING: WeekTotals = { workouts: 0, sets: 0, minutes: 0, prCount: 0 }
export const NO_STATS: Stats = { thisWeek: NOTHING, lastWeek: NOTHING, streak: 0, totalWorkouts: 0 }

// Saved numbers can be from an earlier week, when offline or before the first
// load finishes. Move them along rather than call last week "this week".
export function statsAsOf(stats: Stats, today: Date): Stats {
  const week = startOfWeek(today)
  if (!stats.week || stats.week === localDayKey(week)) return stats
  const fromLastWeek = stats.week === localDayKey(addDays(week, -7))
  return {
    ...stats,
    week: localDayKey(week),
    thisWeek: NOTHING,
    lastWeek: fromLastWeek ? stats.thisWeek : NOTHING,
    streak: fromLastWeek && stats.thisWeek.workouts > 0 ? stats.streak : 0,
  }
}

export function historyStatsAsOf(stats: HistoryStats, today: Date): HistoryStats {
  if (!stats.month || stats.month === localMonthKey(today)) return stats
  return { ...stats, month: localMonthKey(today), monthCount: 0 }
}

export function periodStart(period: Exclude<TrendsPeriod, "ALL">, now = new Date()): Date {
  const today = startOfDay(now)
  switch (period) {
    case "1W": return startOfWeek(today)
    case "1M": return addMonths(today, -1)
    case "3M": return addMonths(today, -3)
    case "6M": return addMonths(today, -6)
    case "YTD": return new Date(today.getFullYear(), 0, 1)
    case "1Y": return addMonths(today, -12)
  }
}

// How many weeks to average over. Time before the first ever workout doesn't
// count, and a range that has only just begun counts as one week.
export function weeksCovered(start: Date, firstWorkout: Date | null, now = new Date()) {
  const from = firstWorkout && firstWorkout > start ? firstWorkout : start
  return Math.max(1, (now.getTime() - from.getTime()) / (7 * 86_400_000))
}
