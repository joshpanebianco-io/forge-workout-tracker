import * as React from "react"
import { BottomNav, type Tab } from "./BottomNav"
import { DeviceFrame } from "./DeviceFrame"
import { OfflineBanner } from "./OfflineBanner"
import { Dock } from "./Dock"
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
  const resting = useWorkoutSession().restEndsAt != null
  return (
    <DeviceFrame>
      <div className="relative flex h-full flex-col">
        <OfflineBanner />
        {/* Status bar spacer (notch area on mobile) */}
        <div className="h-[env(safe-area-inset-top)] shrink-0 md:h-9" />
        {/* Scrollable content */}
        <main
          className="phone-scroll relative flex-1 overflow-y-auto"
          style={{ paddingBottom: `calc(${resting ? 11.5 : 7}rem + env(safe-area-inset-bottom))` }}
        >
          {children}
        </main>
        <Dock onOpenWorkout={() => onChange("workout")} />
        <BottomNav active={active} onChange={onChange} />
      </div>
    </DeviceFrame>
  )
}
