import * as React from "react"

/**
 * Phone-frame wrapper. On desktop, renders a bezeled device viewport
 * centered on screen. On mobile/installed PWA, fills the screen.
 *
 * Both layouts are one element tree restyled at the `md` breakpoint. Don't
 * split them into two trees that each render `children`: hiding one with CSS
 * still mounts it, which runs every query, timer and effect in the app twice.
 */
export function DeviceFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh] w-full text-foreground" style={{ background: "hsl(var(--app-bg))" }}>
      {/* Ambient backdrop — desktop-only decoration. On mobile it sits behind
          the opaque app surface and only costs GPU (large blur filters). */}
      <div className="pointer-events-none fixed inset-0 hidden overflow-hidden md:block">
        <div className="absolute -left-32 -top-32 h-[520px] w-[520px] rounded-full bg-blue-400/20 blur-[120px]" />
        <div className="absolute -right-32 top-1/3 h-[420px] w-[420px] rounded-full bg-indigo-400/20 blur-[120px]" />
        <div className="absolute bottom-0 left-1/3 h-[420px] w-[420px] rounded-full bg-sky-300/15 blur-[120px]" />
      </div>

      <div className="relative md:flex md:min-h-screen md:items-center md:justify-center md:px-6 md:py-10">
        <div className="relative h-[100dvh] w-full md:h-[880px] md:w-[412px] md:shrink-0">
          {/* Bezel */}
          <div className="h-full w-full md:rounded-[56px] md:bg-gradient-to-b md:from-zinc-200 md:to-zinc-400 md:p-[4px] md:shadow-[0_30px_80px_-10px_rgba(15,23,42,0.25),0_0_0_1px_rgba(15,23,42,0.04)] md:dark:from-zinc-700 md:dark:to-zinc-900">
            <div className="h-full w-full md:rounded-[52px] md:bg-zinc-900 md:p-[10px] md:dark:bg-black">
              {/* Screen */}
              <div className="relative h-full w-full overflow-hidden bg-background md:rounded-[44px]">
                {/* Notch */}
                <div className="pointer-events-none absolute left-1/2 top-2 z-50 hidden md:flex h-7 w-32 -translate-x-1/2 items-center justify-end gap-1 rounded-full bg-zinc-900 px-3">
                  <div className="h-1.5 w-1.5 rounded-full bg-zinc-700" />
                  <div className="h-2 w-2 rounded-full bg-zinc-800" />
                </div>
                {children}
              </div>
            </div>
          </div>
          <div className="hidden md:block">
            {/* Side buttons */}
            <div className="absolute -left-[3px] top-32 h-8 w-[3px] rounded-l-sm bg-zinc-400" />
            <div className="absolute -left-[3px] top-44 h-14 w-[3px] rounded-l-sm bg-zinc-400" />
            <div className="absolute -left-[3px] top-64 h-14 w-[3px] rounded-l-sm bg-zinc-400" />
            <div className="absolute -right-[3px] top-40 h-20 w-[3px] rounded-r-sm bg-zinc-400" />

            {/* Hint label */}
            <div className="absolute -bottom-8 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] uppercase tracking-[0.3em] text-zinc-400">
              preview · mobile-first PWA
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
