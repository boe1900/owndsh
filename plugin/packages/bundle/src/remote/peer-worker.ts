import { parentPort, workerData } from 'node:worker_threads'
import { createNodePeerFactory } from './transport-adapters.js'
import { OUTBOUND, INBOUND, MAX_QUEUED, charge, type PeerInit, type Request, type Response } from './peer-protocol.js'

const port = parentPort!
const { iceServers, bindIPv4, counters } = workerData as PeerInit
let closed = false
function post(message: Response) {
  port.postMessage(message)
}
function close() {
  if (closed) return
  closed = true
  peer.close()
  post({ kind: 'close' })
  port.close()
}

// OUTBOUND covers queued IPC plus data already handed to SCTP. Replace
// the IPC charge with the observed SCTP delta in a single atomic operation.
let buffered = 0
function updateBuffer(consumed = 0) {
  const current = peer.bufferedAmount
  Atomics.sub(counters, OUTBOUND, consumed + buffered - current)
  buffered = current
}

const peer = await createNodePeerFactory(iceServers, bindIPv4, updateBuffer)({
  open() { post({ kind: 'open', route: peer.route ?? 'webrtc' }) },
  message(bytes) {
    if (closed) return
    const size = charge(bytes)
    if (Atomics.add(counters, INBOUND, size) + size > MAX_QUEUED) { close(); return }
    const copy = Uint8Array.from(bytes)
    port.postMessage({ kind: 'message', bytes: copy } satisfies Response, [copy.buffer])
  },
  close,
})

async function handle(request: Request) {
  if (closed) return
  switch (request.kind) {
    case 'offer': post({ kind: 'description', sdp: await peer.offer() }); break
    case 'answer': post({ kind: 'description', sdp: await peer.answer(request.sdp) }); break
    case 'accept': await peer.accept(request.sdp); post({ kind: 'description', sdp: '' }); break
    case 'close': close(); break
    case 'send':
      peer.send(request.bytes)
      updateBuffer(charge(request.bytes))
  }
}
port.on('message', (request: Request) => { void handle(request).catch(close) })
