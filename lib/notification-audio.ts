let audioContext: AudioContext | null = null

export function getNotificationAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null
  audioContext ??= new AudioContext()
  return audioContext
}

export async function activateNotificationAudio(): Promise<boolean> {
  const context = getNotificationAudioContext()
  if (!context) return false
  try {
    await context.resume()
    return context.state === "running"
  } catch {
    return false
  }
}
