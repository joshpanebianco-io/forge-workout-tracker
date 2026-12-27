import { useSyncExternalStore } from "react"
import { isSameDay, startOfDay } from "./utils"

// The app can stay open, or sit suspended in the background, past midnight.
// Anything worded as "today", "this week" or "this year" follows this.
let today = startOfDay(new Date())
const listeners = new Set<() => void>()

function check() {
  const now = new Date()
  if (isSameDay(now, today)) return
  today = startOfDay(now)
  listeners.forEach((l) => l())
}

function checkAtMidnight() {
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  setTimeout(() => { check(); checkAtMidnight() }, midnight.getTime() - now.getTime() + 1000)
}

if (typeof window !== "undefined") {
  checkAtMidnight()
  document.addEventListener("visibilitychange", check)
}

export function onDayChange(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useToday() {
  return useSyncExternalStore(onDayChange, () => today)
}
