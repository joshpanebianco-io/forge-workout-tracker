import { CloudOff, CloudUpload } from "lucide-react"

export function OfflineBanner({ online }: { online: boolean }) {
  const Icon = online ? CloudUpload : CloudOff
  return (
    <div className="order-first flex justify-center">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-sm">
        <Icon className="h-3.5 w-3.5" />
        <span>{online ? "Saved on this device — still syncing" : "Offline — changes will sync when you reconnect"}</span>
      </div>
    </div>
  )
}
