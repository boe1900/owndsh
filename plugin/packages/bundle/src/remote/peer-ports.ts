import type { Worker as Thread } from 'node:worker_threads'
import { OUTBOUND, INBOUND, charge, type IceServers, type PeerInit, type Request, type Response, type NativeRequest, type NativeResponse } from './peer-protocol.js'

interface PeerPort {
  post(message: Request): void
  buffered(): number
  stop(): void
}
interface Hooks {
  receive(message: Response): void
  lost(): void
  exited(): void
}

const lib = new URL(import.meta.url.endsWith('.ts') ? '../../lib/' : './', import.meta.url)

export function workerPort(Worker: typeof Thread, iceServers: IceServers, bindIPv4: string | undefined, hooks: Hooks): PeerPort {
  const counters = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT))
  const workerData: PeerInit = { iceServers, bindIPv4, counters }
  const worker = new Worker(new URL('peer-worker.js', lib), {
    name: 'owndsh-rtc', workerData, execArgv: [], env: {},
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
  })
  let grace: NodeJS.Timeout | undefined
  worker.on('error', hooks.lost)
  worker.once('exit', () => { hooks.exited(); hooks.lost(); clearTimeout(grace) })
  worker.on('message', (message: Response) => {
    if (message.kind === 'message') Atomics.sub(counters, INBOUND, charge(message.bytes))
    hooks.receive(message)
  })
  worker.unref()
  return {
    post(message) {
      if (message.kind !== 'send') return worker.postMessage(message)
      Atomics.add(counters, OUTBOUND, charge(message.bytes))
      const copy = Uint8Array.from(message.bytes)
      worker.postMessage({ kind: 'send', bytes: copy } satisfies Request, [copy.buffer])
    },
    buffered: () => Atomics.load(counters, OUTBOUND),
    stop() {
      worker.postMessage({ kind: 'close' } satisfies Request)
      grace = setTimeout(() => { void worker.terminate() }, 1000)
      grace.unref()
    },
  }
}

// Disable an unavailable or crashing binary for this Host process. ICE failures
// and deliberate closes do not trip the circuit. Only werift can pin a bind IP.
let disabled = false
const prebuilds = new Set(['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64'])

export async function nativePort(iceServers: IceServers, hooks: Hooks, signal?: AbortSignal): Promise<PeerPort | undefined> {
  // Desktop 的 fork 默认会再次启动 Electron，强制 Node 模式后原生 wrtc 收包也会崩溃。
  // 直接使用既有的 werift 工作线程，让被控端保持后台运行。
  if (process.versions.electron || disabled || !prebuilds.has(process.platform + '-' + process.arch)) return
  try {
    const { fork } = await import('node:child_process')
    if (signal?.aborted || disabled) return
    return await new Promise<PeerPort | undefined>(resolve => {
      const child = fork(new URL('peer-native.js', lib), [], {
        execArgv: ['--max-old-space-size=64', '--max-semi-space-size=4'],
        env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
      })
      let ready = false, stopped = false
      let queued = 0, buffered = 0
      let grace: NodeJS.Timeout | undefined
      const deadline = setTimeout(failed, 2500)
      function finishStartup() {
        clearTimeout(deadline)
        signal?.removeEventListener('abort', cancel)
      }
      function cancel() {
        if (stopped) return
        stopped = true
        finishStartup()
        child.kill('SIGKILL')
        resolve(undefined)
      }
      function failed() {
        if (stopped) return
        disabled = true
        if (ready) hooks.lost()
        else cancel()
      }
      function post(message: NativeRequest) {
        if (message.kind === 'send') queued += charge(message.bytes)
        try {
          child.send(message, error => { if (error) failed() })
        } catch { failed() }
      }
      child.on('error', failed)
      child.on('disconnect', failed)
      child.once('exit', failed)
      child.once('close', () => {
        failed()
        clearTimeout(grace)
        if (ready) hooks.exited()
      })
      child.on('message', (message: NativeResponse) => {
        if (stopped) return
        if (message.kind === 'ready') {
          ready = true
          finishStartup()
          resolve({
            post, buffered: () => queued + buffered,
            stop() {
              stopped = true
              post({ kind: 'close' })
              grace = setTimeout(() => child.kill('SIGKILL'), 1000)
              grace.unref()
            },
          })
          return
        }
        if (!ready) { failed(); return }
        if (message.kind === 'buffer') {
          queued -= message.consumed
          buffered = message.buffered
          return
        }
        if (message.kind === 'message') post({ kind: 'received', size: charge(message.bytes) })
        hooks.receive(message)
      })
      child.unref()
      child.channel?.unref()
      signal?.addEventListener('abort', cancel, { once: true })
      post({ kind: 'init', iceServers })
    })
  } catch { disabled = true; return }
}
