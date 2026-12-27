import * as React from "react"
import { createPortal } from "react-dom"
import { Check, Loader2, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { APP_VERSION } from "@/lib/version"
import { cn } from "@/lib/utils"

export type UpdateStage = "available" | "updating" | "updated"

const STAGES = {
  available: {
    title: "Update available",
    text: "Reload to install the new version.",
    badge: "bg-primary/10 text-primary",
    icon: <Sparkles className="h-6 w-6" />,
  },
  updating: {
    title: "Updating Forge",
    text: "This only takes a moment.",
    badge: "bg-primary/10 text-primary",
    icon: <Loader2 className="h-6 w-6 animate-spin" />,
  },
  updated: {
    title: "Forge is updated",
    text: `You're now on version ${APP_VERSION}.`,
    badge: "bg-success/10 text-success",
    icon: <Check className="h-6 w-6 animate-in zoom-in-50 duration-300" strokeWidth={3} />,
  },
}

// One pop-up from the question to the tick, all the same size. index.html has a
// copy of the "updating" stage to show while the page reloads.
export function UpdateDialog({ stage, onUpdate, onClose }: {
  stage: UpdateStage
  onUpdate: () => void
  onClose: () => void
}) {
  const { title, text, badge, icon } = STAGES[stage]
  const asking = stage === "available"
  const closable = stage !== "updating"

  React.useEffect(() => {
    if (!closable) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [closable, onClose])

  return createPortal(
    <div
      onClick={(e) => { if (closable && e.target === e.currentTarget) onClose() }}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center px-6 transition-colors duration-300",
        asking ? "bg-black/60" : "bg-[hsl(var(--app-bg))]",
      )}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        className={cn(
          "w-full max-w-sm overflow-hidden rounded-3xl glass ring-inset-border shadow-soft",
          asking && "animate-fade-in",
        )}
      >
        <div className="flex flex-col items-center gap-3 px-6 pb-5 pt-6 text-center">
          <div className={cn("flex h-12 w-12 items-center justify-center rounded-full", badge)}>{icon}</div>
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
        </div>
        <div className="flex gap-2 px-5 pb-5">
          {asking && <Button variant="secondary" className="flex-1" onClick={onClose}>Later</Button>}
          <Button className="flex-1" disabled={!closable} onClick={asking ? onUpdate : onClose}>
            {asking ? "Reload now" : stage === "updating" ? "Please wait…" : "OK"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
