// A workout left open longer than this is assumed forgotten and gets saved.
export const MAX_SESSION_MIN = 120
// How long before the limit the active session starts showing a countdown.
export const CLOSE_WARNING_MIN = 10

export function sessionDeadline(startedAt: string): number {
  return new Date(startedAt).getTime() + MAX_SESSION_MIN * 60_000
}
