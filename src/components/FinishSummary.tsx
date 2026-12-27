import * as React from "react"
import { Trophy } from "lucide-react"
import { ScreenHeader } from "@/components/ScreenHeader"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { fmtLift, type WorkoutSummary } from "@/lib/lifts"
import { plural } from "@/lib/utils"

export function FinishSummary({ summary, error, onDone, children }: {
  summary: WorkoutSummary
  error: string | null
  onDone: () => void
  children?: React.ReactNode
}) {
  const { title, minutes, sets, reps, exercises, records, incomplete } = summary
  return (
    <div className="pb-4">
      <ScreenHeader subtitle={error ? "Not saved" : "Workout saved"} title={title} />
      <div className="flex flex-col gap-5 px-5">
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error} Your workout is still open, so you can try again.
          </p>
        )}
        <Card className="grid grid-cols-[1.5fr_1fr_1fr] items-end gap-3 border-none bg-gradient-to-br from-blue-500 to-indigo-600 p-5 text-white shadow-soft">
          <Figure value={minutes} label={minutes === 1 ? "minute" : "minutes"} className="text-[44px]" />
          <Figure value={sets} label={sets === 1 ? "set" : "sets"} className="text-2xl" />
          <Figure value={reps} label={reps === 1 ? "rep" : "reps"} className="text-2xl" />
        </Card>

        <Section title="New PRs">
          {records.length > 0 ? (
            <div className="flex flex-col gap-2">
              {records.map((r) => (
                <Card key={r.id} className="flex items-center gap-3 p-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 ring-1 ring-amber-200">
                    <Trophy className="h-5 w-5 text-amber-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{r.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.previous ? `Up from ${fmtLift(r.previous)}` : "First record"}
                    </p>
                  </div>
                  <p className="num text-base font-bold">{fmtLift(r.lift)}</p>
                </Card>
              ))}
            </div>
          ) : !incomplete && (
            <Card className="p-4 text-sm text-muted-foreground">No new PRs this time.</Card>
          )}
          {incomplete && (
            <p className="mt-2 text-xs text-muted-foreground">
              Some past lifts couldn't be loaded, so any other PRs will show in Stats.
            </p>
          )}
        </Section>

        {children}

        {exercises.length > 0 && (
          <Section title="What you did">
            <Card className="divide-y divide-border/60 px-4">
              {exercises.map((e) => (
                <div key={e.id} className="flex items-baseline justify-between gap-3 py-3.5 text-sm">
                  <span className="min-w-0 truncate font-semibold">{e.name}</span>
                  <span className="num shrink-0 text-muted-foreground">
                    {plural(e.sets, "set")}, best {fmtLift(e.top)}
                  </span>
                </div>
              ))}
            </Card>
          </Section>
        )}

        <Button size="lg" onClick={onDone}>{error ? "Back to workout" : "Done"}</Button>
      </div>
    </div>
  )
}

function Figure({ value, label, className }: { value: number; label: string; className: string }) {
  return (
    <div>
      <p className={`num font-bold leading-none ${className}`}>{value}</p>
      <p className="mt-1.5 text-[13px] text-blue-50">{label}</p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{title}</h2>
      {children}
    </section>
  )
}
