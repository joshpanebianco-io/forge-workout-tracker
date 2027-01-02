import * as React from "react"
import { flushSync } from "react-dom"

const DRAG_AFTER_PX = 8
const FLICK_PX = 40
const FLICK_MS = 100

// Lets a bar be dragged or flicked to the top or bottom of its parent. The whole
// bar can be grabbed, including its buttons, which still work when just tapped.
export function useEdgeDrag(atTop: boolean, onMove: (toTop: boolean) => void) {
  const ref = React.useRef<HTMLDivElement>(null)
  const justDropped = React.useRef(false)
  const listening = React.useRef<AbortController>(null)
  React.useEffect(() => () => listening.current?.abort(), [])

  // Puts the bar in its new place, then slides it there from where it was.
  const moveTo = (toTop: boolean) => {
    const bar = ref.current!
    const from = bar.getBoundingClientRect().top
    flushSync(() => onMove(toTop))
    bar.style.transform = ""
    const offset = from - bar.getBoundingClientRect().top
    bar.animate?.(
      [{ transform: `translateY(${offset}px)` }, { transform: "none" }],
      { duration: 250, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    )
  }

  const onPointerDown = (down: React.PointerEvent) => {
    if (!down.isPrimary || down.button !== 0) return
    listening.current?.abort()
    const { signal } = listening.current = new AbortController()
    justDropped.current = false
    const bar = ref.current!
    const { offsetTop, offsetHeight } = bar
    const room = bar.parentElement!.clientHeight
    let dragging = false
    let moved = 0
    let trail: { y: number; at: number }[] = []

    const drag = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return
      const distance = e.clientY - down.clientY
      if (!dragging && Math.abs(distance) < DRAG_AFTER_PX) return
      dragging = true
      trail = [...trail.filter((p) => e.timeStamp - p.at < FLICK_MS), { y: e.clientY, at: e.timeStamp }]
      moved = Math.min(room - offsetTop - offsetHeight, Math.max(-offsetTop, distance))
      bar.style.transform = `translateY(${moved}px)`
    }
    const drop = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return
      listening.current?.abort()
      if (!dragging) return
      // A mouse clicks whatever it lets go of, which shouldn't press a button.
      justDropped.current = true
      setTimeout(() => { justDropped.current = false }, 50)
      if (e.type === "pointercancel") return moveTo(atTop)
      const start = trail.find((p) => e.timeStamp - p.at < FLICK_MS)
      const flick = start ? e.clientY - start.y : 0
      moveTo(Math.abs(flick) > FLICK_PX ? flick < 0 : offsetTop + moved + offsetHeight / 2 < room / 2)
    }
    // On the window, as a fast mouse can leave the bar before it starts to follow.
    window.addEventListener("pointermove", drag, { signal })
    window.addEventListener("pointerup", drop, { signal })
    window.addEventListener("pointercancel", drop, { signal })
  }

  const onClickCapture = (e: React.MouseEvent) => {
    if (justDropped.current) e.stopPropagation()
  }

  return { bar: { ref, onPointerDown, onClickCapture }, moveTo }
}
