import type { RemoteDshLink } from './secure-link.js'

const losses = new Set(['ENT_REMOTE_NETWORK', 'ENT_REMOTE_DIRECT_LOST'])
export const retryableDial = new Set([...losses, 'ENT_PLATFORM_UNAVAILABLE', 'ENT_REMOTE_UNAVAILABLE', 'ENT_REMOTE_TIMEOUT'])

export function remoteLinkRetryable(link: RemoteDshLink): boolean {
  const reason: unknown = link.signal.reason
  return !!link.hostPublicKey && link.signal.aborted && reason instanceof Error && losses.has(reason.message)
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

// Reopen only the authenticated carrier. No user action or stream payload enters this loop.
export async function recoverRemoteLink(
  previous: RemoteDshLink,
  signal: AbortSignal,
  dial: (expectedHostKey: string, relayOnly: boolean, signal: AbortSignal) => Promise<RemoteDshLink>,
): Promise<RemoteDshLink> {
  const key = previous.hostPublicKey
  if (!key || !remoteLinkRetryable(previous)) throw new Error('ENT_REMOTE_CLOSED')
  const reason: unknown = previous.signal.reason
  const relayOnly = reason instanceof Error && reason.message === 'ENT_REMOTE_DIRECT_LOST'
  for (let attempt = 0; ; attempt++) {
    await pause(Math.floor((0.5 + Math.random() / 2) * Math.min(8_000, 750 * 2 ** attempt)), signal)
    signal.throwIfAborted()
    try {
      const next = await dial(key, relayOnly, signal)
      if (signal.aborted || next.deviceId !== previous.deviceId || next.hostPublicKey !== key || next.signal.aborted) {
        await next.close()
        throw new Error('ENT_REMOTE_CLOSED')
      }
      return next
    } catch (error) {
      if (signal.aborted || attempt >= 5 || !(error instanceof Error) || !retryableDial.has(error.message)) throw error
    }
  }
}
