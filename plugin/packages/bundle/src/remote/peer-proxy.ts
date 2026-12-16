import type { DirectPeerFactory } from '@owndsh/remote-core'
import { MAX_QUEUED, charge, type Description, type IceServers, type Response, type Route } from './peer-protocol.js'
import { nativePort, workerPort } from './peer-ports.js'

// Further links stay on relay while this process is already running four ICE stacks.
let activeWorkers = 0

export function createIsolatedPeerFactory(iceServers: IceServers, bindIPv4?: string, supportsSubprocess = true): DirectPeerFactory {
  return async (events, signal?: AbortSignal) => {
    const { Worker } = await import('node:worker_threads')
    signal?.throwIfAborted()
    if (activeWorkers >= 4) throw new Error('ENT_REMOTE_LIMIT')
    activeWorkers++
    let route: Route = 'webrtc'
    let opened = false, closed = false
    let pending: { resolve(sdp: string): void; reject(error: Error): void } | undefined
    function close() {
      if (closed) return
      closed = true
      signal?.removeEventListener('abort', close)
      pending?.reject(new Error('ENT_REMOTE_CLOSED'))
      pending = undefined
      port?.stop()
    }
    function lost() {
      if (closed) return
      close()
      events.close()
    }
    function receive(message: Response) {
      if (closed) return
      switch (message.kind) {
        case 'open':
          route = message.route
          opened = true
          events.open()
          break
        case 'message': events.message(message.bytes); break
        case 'description':
          pending?.resolve(message.sdp)
          pending = undefined
          break
        case 'close': lost()
      }
    }

    // Select once, before any negotiation or application data is submitted.
    // An established peer is never restarted or replayed on another backend.
    const hooks = { receive, lost, exited() { activeWorkers-- } }
    let port: ReturnType<typeof workerPort>
    try {
      const native = bindIPv4 || !supportsSubprocess ? undefined : await nativePort(iceServers, hooks, signal)
      if (!native) signal?.throwIfAborted()
      port = native ?? workerPort(Worker, iceServers, bindIPv4, hooks)
    } catch (error) { hooks.exited(); throw error }
    if (closed) { port.stop(); throw new Error('ENT_REMOTE_CLOSED') }
    if (signal?.aborted) { close(); signal.throwIfAborted() }
    signal?.addEventListener('abort', close, { once: true })

    function describe(message: Description) {
      return new Promise<string>((resolve, reject) => {
        if (closed || pending) throw new Error('ENT_REMOTE_CLOSED')
        pending = { resolve, reject }
        port.post(message)
      })
    }
    return {
      offer: () => describe({ kind: 'offer' }),
      answer: sdp => describe({ kind: 'answer', sdp }),
      async accept(sdp) { await describe({ kind: 'accept', sdp }) },
      get route() { return route },
      get bufferedAmount() { return port.buffered() },
      send(bytes) {
        if (closed || !opened) throw new Error('ENT_REMOTE_CLOSED')
        if (port.buffered() + charge(bytes) > MAX_QUEUED) throw new Error('ENT_REMOTE_LIMIT')
        port.post({ kind: 'send', bytes })
      },
      close,
    }
  }
}
