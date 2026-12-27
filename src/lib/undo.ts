import { useSyncExternalStore } from "react"

const VISIBLE_MS = 6_000

type Undo = { message: string; onUndo: () => void }

let current: Undo | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function show(next: Undo | null) {
  clearTimeout(timer)
  current = next
  if (next) timer = setTimeout(() => show(null), VISIBLE_MS)
  listeners.forEach((l) => l())
}

export const offerUndo = (message: string, onUndo: () => void) => show({ message, onUndo })
export const dismissUndo = () => show(null)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useUndo() {
  return useSyncExternalStore(subscribe, () => current)
}
