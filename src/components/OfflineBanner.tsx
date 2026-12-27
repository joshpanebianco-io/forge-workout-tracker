import { useSyncExternalStore } from "react"
import { CloudOff, CloudUpload } from "lucide-react"
import { isSyncStuck, subscribeSyncStatus } from "@/lib/mutation-queue"
import { useNetworkStatus } from "@/lib/network"

export function OfflineBanner() {
  const { online } = useNetworkStatus()
  const stuck = useSyncExternalStore(subscribeSyncStatus, isSyncStuck)
  if (online && !stuck) return null
  const Icon = online ? CloudUpload : CloudOff
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-center px-3 pt-[max(env(safe-area-inset-top),8px)]">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-sm">
        <Icon className="h-3.5 w-3.5" />
        <span>{online ? "Saved on this device — still syncing" : "Offline — changes will sync when you reconnect"}</span>
      </div>
    </div>
  )
}
