import * as React from "react"
import { CloudAlert } from "lucide-react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { useAuth } from "@/lib/auth"
import {
  dismissRefusedChanges, getRefusedChanges, isAllSent, subscribeSyncStatus, type MutationKind,
} from "@/lib/mutation-queue"

const NAMES: Record<MutationKind, string> = {
  toggleSetDone: "ticking a set",
  updateSet: "editing a set",
  updateSets: "editing a set",
  deleteSet: "deleting a set",
  addSet: "adding a set",
  finishWorkout: "finishing a workout",
  updateWorkoutTitle: "renaming a workout",
  discardWorkout: "discarding a workout",
  addExerciseToWorkout: "adding an exercise to a workout",
  removeExerciseFromWorkout: "removing an exercise from a workout",
  reorderExercises: "reordering a workout",
  updateProfile: "updating your profile",
  createExercise: "creating an exercise",
  deleteExercise: "deleting an exercise",
  renameExerciseOverride: "renaming an exercise",
  renameExerciseOwn: "renaming an exercise",
  createRoutine: "creating a routine",
  updateRoutine: "changing a routine",
  updateRoutineTargets: "updating a routine's targets",
  deleteRoutine: "deleting a routine",
  reorderRoutines: "reordering your routines",
  startEmptyWorkout: "starting a workout",
  startWorkoutFromRoutine: "starting a workout",
}

// Mounted once for the whole signed-in app. A refusal that arrives while the
// screen that made the change is still waiting is shown there instead.
export function RefusedChanges({ onDismiss }: { onDismiss: () => void }) {
  const { user } = useAuth()
  const all = React.useSyncExternalStore(subscribeSyncStatus, getRefusedChanges)
  // Until the rest is sent, the app can't show what the server really has.
  const allSent = React.useSyncExternalStore(subscribeSyncStatus, isAllSent)
  const refused = all.filter((r) => r.userId === user?.id)
  if (!user || !allSent || refused.length === 0) return null

  const names = [...new Set(refused.map((r) => NAMES[r.kind]))]
  const dismiss = () => {
    dismissRefusedChanges(user.id)
    onDismiss()
  }
  return (
    <ConfirmDialog
      open
      onOpenChange={dismiss}
      title={refused.length === 1 ? "A change wasn't saved" : `${refused.length} changes weren't saved`}
      description={`The server didn't accept ${new Intl.ListFormat("en").format(names)}. The app is back to showing what's saved, so please check it and try again.`}
      confirmLabel="OK"
      tone="info"
      icon={<CloudAlert className="h-6 w-6" />}
      hideCancel
      onConfirm={dismiss}
    />
  )
}
