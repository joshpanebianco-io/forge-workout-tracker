import * as React from "react"
import { GripVertical, Loader2 } from "lucide-react"
import {
  DndContext, PointerSensor, TouchSensor, KeyboardSensor, useSensor, useSensors,
  closestCenter, type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext, useSortable, verticalListSortingStrategy, arrayMove,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Sheet } from "@/components/ui/sheet"
import { Button } from "@/components/ui/button"
import { cn, errorMessage } from "@/lib/utils"

type Item = { id: string; name: string; done: number; total: number }

export function ReorderSheet({ items, routineName, onClose, onSave }: {
  items: Item[]
  // The routine this workout came from, if it still exists.
  routineName?: string
  onClose: () => void
  onSave: (ids: string[], alsoRoutine: boolean) => Promise<void>
}) {
  const [order, setOrder] = React.useState(items)
  const [alsoRoutine, setAlsoRoutine] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    setOrder((cur) => arrayMove(
      cur,
      cur.findIndex((i) => i.id === active.id),
      cur.findIndex((i) => i.id === over.id),
    ))
  }

  const save = async () => {
    const moved = order.some((item, i) => item.id !== items[i].id)
    if (!moved && !alsoRoutine) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSave(order.map((i) => i.id), alsoRoutine)
      onClose()
    } catch (e) {
      setError(errorMessage(e, "Couldn't save the new order."))
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !saving) onClose() }} title="Reorder exercises">
      <p className="mb-3 text-sm text-muted-foreground">Drag the dots to move an exercise.</p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ol className="flex flex-col gap-2">
            {order.map((item) => <Row key={item.id} item={item} />)}
          </ol>
        </SortableContext>
      </DndContext>

      {routineName && (
        <button
          role="switch"
          aria-checked={alsoRoutine}
          onClick={() => setAlsoRoutine((v) => !v)}
          className="mt-3 flex w-full items-center justify-between gap-4 py-3 text-left"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Use this order next time too</span>
            <span className="block truncate text-xs text-muted-foreground">Changes the {routineName} routine</span>
          </span>
          <span className={cn(
            "flex h-7 w-12 shrink-0 rounded-full p-[3px] transition-colors",
            alsoRoutine ? "justify-end bg-primary" : "justify-start bg-muted-foreground/60",
          )}>
            <span className="h-[22px] w-[22px] rounded-full bg-white" />
          </span>
        </button>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      )}
      <Button size="lg" className="mt-3 w-full" onClick={save} disabled={saving}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Done"}
      </Button>
    </Sheet>
  )
}

function Row({ item }: { item: Item }) {
  const {
    attributes, listeners, setNodeRef, transform, transition, isDragging, index, newIndex,
  } = useSortable({ id: item.id })
  // Counts from where the row would land, so the numbers follow the drag.
  const number = (newIndex < 0 ? index : newIndex) + 1
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex h-14 items-center rounded-2xl bg-card pr-4 ring-inset-border",
        isDragging && "relative z-10 shadow-lg ring-2 ring-primary",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Move ${item.name}`}
        // Only the handle blocks scrolling, so a long list still scrolls.
        className="flex h-14 w-11 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical className="h-5 w-5" />
      </button>
      <span className="num w-7 shrink-0 text-sm font-bold text-primary">{number}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.name}</span>
      <span className="num ml-2 shrink-0 text-xs text-muted-foreground">{item.done}/{item.total}</span>
    </li>
  )
}
