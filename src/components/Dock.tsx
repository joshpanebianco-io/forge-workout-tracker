import { GripVertical, Timer, X } from "lucide-react"
import { Card } from "@/components/ui/card"
import { OfflineBanner } from "./OfflineBanner"
import { useEdgeDrag } from "@/lib/edge-drag"
import { useTick, useWorkoutSession } from "@/lib/session"
import { dismissUndo, useUndo } from "@/lib/undo"
import { cn } from "@/lib/utils"

// Floats over every tab, from the status bar down to the bottom nav.
export function Dock({ online, showBanner, onOpenWorkout }: {
  online: boolean
  showBanner: boolean
  onOpenWorkout: () => void
}) {
  const { restEndsAt } = useWorkoutSession()
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] top-[max(env(safe-area-inset-top),0.5rem)] z-30 flex flex-col gap-2 md:absolute md:top-11">
      {showBanner && <OfflineBanner online={online} />}
      <UndoToast />
      {restEndsAt != null && <RestBar endsAt={restEndsAt} onOpenWorkout={onOpenWorkout} />}
    </div>
  )
}

function UndoToast() {
  const undo = useUndo()
  return (
    <div role="status" className="mt-auto">
      {undo && (
        <div className="pointer-events-auto flex animate-fade-in items-center justify-between rounded-2xl border bg-card py-1 pl-4 pr-1.5 text-sm text-card-foreground shadow-lg shadow-slate-900/15">
          {undo.message}
          <button
            onClick={() => { dismissUndo(); undo.onUndo() }}
            className="h-11 rounded-xl px-4 font-bold text-primary hover:bg-secondary"
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

function RestBar({ endsAt, onOpenWorkout }: { endsAt: number; onOpenWorkout: () => void }) {
  const { adjustRest, clearRest, restAtTop, moveRest } = useWorkoutSession()
  const { bar, moveTo } = useEdgeDrag(restAtTop, moveRest)
  const now = useTick(1000)
  const remaining = Math.max(0, Math.ceil((endsAt - now) / 1000))
  return (
    <div
      {...bar}
      className={cn(
        "pointer-events-auto cursor-grab touch-none select-none rounded-2xl shadow-lg shadow-slate-900/15 active:cursor-grabbing",
        restAtTop && "-order-1",
      )}
    >
    <Card className="tint-blue flex items-center gap-1.5 p-2">
      <button
        onClick={() => moveTo(!restAtTop)}
        aria-label={`Move rest timer to the ${restAtTop ? "bottom" : "top"}`}
        className="-mr-1.5 flex h-11 w-8 shrink-0 cursor-[inherit] items-center justify-center rounded-xl"
      >
        <GripVertical className="h-5 w-5 opacity-70" />
      </button>
      <button
        onClick={onOpenWorkout}
        aria-label="Back to workout"
        className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 text-left"
      >
        <Timer className="h-5 w-5 shrink-0" />
        <span>
          <span className="block text-[11px] font-semibold leading-tight">
            {remaining === 0 ? "Rest complete" : "Resting"}
          </span>
          <span className="num block text-xl font-bold leading-tight">
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
          </span>
        </span>
      </button>
      <AdjustButton label="15 seconds less rest" onClick={() => adjustRest(-15)}>−15s</AdjustButton>
      <AdjustButton label="15 seconds more rest" onClick={() => adjustRest(15)}>+15s</AdjustButton>
      <button
        onClick={clearRest}
        aria-label="Skip rest"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl hover:bg-card/60"
      >
        <X className="h-[18px] w-[18px]" />
      </button>
    </Card>
    </div>
  )
}

function AdjustButton({ label, onClick, children }: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className="num h-11 w-[52px] shrink-0 rounded-xl bg-card text-[13px] font-bold active:scale-95"
    >
      {children}
    </button>
  )
}
