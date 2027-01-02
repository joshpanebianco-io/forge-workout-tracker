import * as React from "react"
import { BottomNav, type Tab } from "./BottomNav"
import { DeviceFrame } from "./DeviceFrame"
import { Dock } from "./Dock"
import { isSyncStuck, subscribeSyncStatus } from "@/lib/mutation-queue"
import { useNetworkStatus } from "@/lib/network"
import { useWorkoutSession } from "@/lib/session"

export function AppShell({
  active,
  onChange,
  children,
}: {
  active: Tab
  onChange: (t: Tab) => void
  children: React.ReactNode
}) {
  const { restEndsAt, restAtTop } = useWorkoutSession()
  const resting = restEndsAt != null
  const { online } = useNetworkStatus()
  const syncStuck = React.useSyncExternalStore(subscribeSyncStatus, isSyncStuck)
  const showBanner = !online || syncStuck
  const spaceAbove = resting && restAtTop ? (showBanner ? 6.5 : 4.25) : 0
  const spaceBelow = resting && !restAtTop ? 11.5 : 7

  // Keeps what you're looking at still when the space above it changes, unless
  // you're at the very top, where the timer would cover the heading.
  const main = React.useRef<HTMLElement>(null)
  const scrolled = React.useRef(0)
  const lastSpace = React.useRef(0)
  React.useLayoutEffect(() => {
    const space = parseFloat(getComputedStyle(main.current!).paddingTop) || 0
    if (scrolled.current > 0) main.current!.scrollTop = scrolled.current + space - lastSpace.current
    lastSpace.current = space
  }, [spaceAbove])

  return (
    <DeviceFrame>
      <div className="relative flex h-full flex-col">
        {/* Status bar spacer (notch area on mobile) */}
        <div className="h-[env(safe-area-inset-top)] shrink-0 md:h-9" />
        {/* Scrollable content */}
        <main
          ref={main}
          onScroll={(e) => { scrolled.current = e.currentTarget.scrollTop }}
          className="phone-scroll relative flex-1 overflow-y-auto"
          style={{
            paddingTop: `${spaceAbove}rem`,
            paddingBottom: `calc(${spaceBelow}rem + env(safe-area-inset-bottom))`,
          }}
        >
          {children}
        </main>
        <Dock online={online} showBanner={showBanner} onOpenWorkout={() => onChange("workout")} />
        <BottomNav active={active} onChange={onChange} />
      </div>
    </DeviceFrame>
  )
}
