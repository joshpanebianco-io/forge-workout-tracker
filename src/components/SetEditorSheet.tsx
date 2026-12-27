import * as React from "react"
import { Loader2, Trash2 } from "lucide-react"
import { Sheet } from "@/components/ui/sheet"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import type { SetValues } from "@/lib/api"
import type { SetEntry } from "@/lib/types"
import { errorMessage } from "@/lib/utils"

const asText = (n: number | undefined) => (n ? String(n) : "")

export function SetEditorSheet({
  set, setNumber, exerciseName, alsoFills, onClose, onSave, onDelete,
}: {
  set: SetEntry
  setNumber: number
  exerciseName: string
  // Numbers of the later sets that will take the same values.
  alsoFills: number[]
  onClose: () => void
  onSave: (values: SetValues, tick: boolean) => Promise<void>
  onDelete: () => void
}) {
  const [weight, setWeight] = React.useState(asText(set.weight))
  const [reps, setReps] = React.useState(asText(set.reps))
  const [rest, setRest] = React.useState(asText(set.rest))
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const save = async (tick: boolean) => {
    setSaving(true)
    setError(null)
    try {
      await onSave({
        weight: Number(weight) || 0,
        reps: Number(reps) || 0,
        rest: rest ? Math.max(0, Math.round(Number(rest))) : null,
      }, tick)
      onClose()
    } catch (e) {
      setError(errorMessage(e, "Failed to save"))
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose() }} title={`${exerciseName} · Set ${setNumber}`}>
      <div className="flex flex-col gap-4">
        <FieldStepper label="Weight (kg)" value={weight} onChange={setWeight} step={2.5} />
        <FieldStepper label="Reps" value={reps} onChange={setReps} step={1} integer />
        <FieldStepper label="Rest (seconds, optional)" value={rest} onChange={setRest} step={15} integer />

        {alsoFills.length > 0 && (
          <p className="tint-blue rounded-lg px-3 py-2.5 text-sm">
            Also fills {alsoFills.length === 1 ? "set" : "sets"} {listOf(alsoFills)}
          </p>
        )}
        {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}

        <div className="flex flex-col gap-2 pt-1">
          <Button size="lg" onClick={() => save(!set.done)} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : set.done ? "Save" : `Save and tick set ${setNumber}`}
          </Button>
          <div className="flex gap-2">
            {!set.done && (
              <Button variant="secondary" className="flex-1 px-2" onClick={() => save(false)} disabled={saving}>
                Save without ticking
              </Button>
            )}
            <Button variant="destructive" className="flex-1 px-2" onClick={onDelete} disabled={saving}>
              <Trash2 className="h-4 w-4" /> Delete set
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  )
}

function listOf(numbers: number[]) {
  if (numbers.length < 2) return numbers.join("")
  return `${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`
}

function FieldStepper({
  label, value, onChange, step, integer = false,
}: {
  label: string
  value: string
  onChange: React.Dispatch<React.SetStateAction<string>>
  step: number
  integer?: boolean
}) {
  const id = React.useId()
  const adjust = (delta: number) => onChange((cur) => {
    const n = Math.max(0, (Number(cur) || 0) + delta)
    return n % 1 === 0 ? String(n) : n.toFixed(1)
  })
  const button = "flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary text-lg font-bold ring-inset-border hover:bg-secondary/70 active:scale-95"
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <button onClick={() => adjust(-step)} aria-label={`Less: ${label}`} className={button}>−</button>
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          step={integer ? "1" : "0.5"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="num h-12 flex-1 text-center text-xl font-bold"
        />
        <button onClick={() => adjust(step)} aria-label={`More: ${label}`} className={button}>+</button>
      </div>
    </div>
  )
}
