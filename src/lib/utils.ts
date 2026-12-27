import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatWeight(kg: number) {
  if (!Number.isFinite(kg)) return "—"
  return kg % 1 === 0 ? `${kg}` : kg.toFixed(1)
}

export function fmtMinutes(min: number) {
  const m = Math.round(min)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r === 0 ? `${h}h` : `${h}h ${r}m`
}

// Rejected writes throw the server's plain error object, not an Error.
export function errorMessage(e: unknown, fallback: string) {
  return (e as { message?: string } | null)?.message || fallback
}

export function plural(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`
}

export function fmtElapsed(seconds: number) {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(seconds % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

export function formatDate(d: Date | string) {
  const date = typeof d === "string" ? new Date(d) : d
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })
}

export function formatTime(d: Date | string) {
  const date = typeof d === "string" ? new Date(d) : d
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}

// Names the year only when it isn't the current one.
export function shortDate(d: Date | string, now = new Date()) {
  const date = new Date(d)
  return date.toLocaleDateString(undefined, {
    month: "short", day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  })
}

export function relativeDay(d: Date | string) {
  const date = typeof d === "string" ? new Date(d) : d
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const target = new Date(date)
  target.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - target.getTime()) / 86_400_000)
  if (diff === 0) return "Today"
  if (diff === 1) return "Yesterday"
  if (diff < 7) return `${diff}d ago`
  if (diff < 30) return `${Math.floor(diff / 7)}w ago`
  if (diff < 365) return `${Math.floor(diff / 30)}mo ago`
  return `${Math.floor(diff / 365)}y ago`
}

export function startOfWeek(d: Date) {
  const date = new Date(d)
  const day = date.getDay()
  const offset = day === 0 ? -6 : 1 - day
  date.setDate(date.getDate() + offset)
  date.setHours(0, 0, 0, 0)
  return date
}

export function addDays(d: Date, n: number) {
  const date = new Date(d)
  date.setDate(date.getDate() + n)
  return date
}

export function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

export function formatWeekRange(start: Date, now = new Date()) {
  const end = addDays(start, 6)
  const thisYear = [start, end].some((d) => d.getFullYear() === now.getFullYear())
  const year = thisYear ? "" : `, ${end.getFullYear()}`
  const sameMonth = start.getMonth() === end.getMonth()
  const monthFmt: Intl.DateTimeFormatOptions = { month: "short" }
  if (sameMonth) {
    return `${start.toLocaleDateString(undefined, monthFmt)} ${start.getDate()} – ${end.getDate()}${year}`
  }
  return `${start.toLocaleDateString(undefined, monthFmt)} ${start.getDate()} – ${end.toLocaleDateString(undefined, monthFmt)} ${end.getDate()}${year}`
}

export function startOfMonth(d: Date) {
  const date = new Date(d.getFullYear(), d.getMonth(), 1)
  date.setHours(0, 0, 0, 0)
  return date
}

export function startOfDay(d: Date) {
  const date = new Date(d)
  date.setHours(0, 0, 0, 0)
  return date
}

// Local-timezone YYYY-MM-DD. Use as a Map/Set key when bucketing by day.
// Avoids `.toISOString().slice(0,10)`, which silently shifts to the UTC day.
export function localDayKey(d: Date) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function localMonthKey(d: Date) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  return `${y}-${m}`
}

// A month before 31 December is 30 November, not "31 November" (1 December).
export function addMonths(d: Date, n: number) {
  const date = new Date(d)
  date.setMonth(date.getMonth() + n)
  if (date.getDate() !== d.getDate()) date.setDate(0)
  return date
}

// Consecutive weeks with at least one workout. A week that hasn't had one yet
// doesn't break the streak until it's over — otherwise it reads 0 every Monday.
export function weekStreak(workoutDates: string[], now = new Date()) {
  const trained = new Set(workoutDates.map((d) => localDayKey(startOfWeek(new Date(d)))))
  let cursor = startOfWeek(now)
  if (!trained.has(localDayKey(cursor))) cursor = addDays(cursor, -7)
  let streak = 0
  while (trained.has(localDayKey(cursor))) {
    streak++
    cursor = addDays(cursor, -7)
  }
  return streak
}

// Exercises whose current record was set in the given workout. A record is
// dated by the start time of the workout it came from.
export function prExerciseIds(
  prs: { exerciseId: string; date: string }[],
  workoutDate: string,
): Set<string> {
  const at = new Date(workoutDate).getTime()
  return new Set(prs.filter((p) => new Date(p.date).getTime() === at).map((p) => p.exerciseId))
}

export function weekLabel(start: Date, now = new Date()) {
  const thisWeek = startOfWeek(now)
  const lastWeek = addDays(thisWeek, -7)
  if (isSameDay(start, thisWeek)) return "This week"
  if (isSameDay(start, lastWeek)) return "Last week"
  const weeksAgo = Math.round((thisWeek.getTime() - start.getTime()) / (7 * 86_400_000))
  if (weeksAgo > 0 && weeksAgo < 8) return `${weeksAgo} weeks ago`
  return formatWeekRange(start, now)
}
