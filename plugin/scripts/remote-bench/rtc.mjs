// Same native wrtc dependency on both sides, local signaling only.
// Keep the projects' process bridges and ordered DataChannels intact.
import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { fileURLToPath } from 'node:url'
import { createIsolatedPeerFactory } from '../../packages/bundle/src/remote/peer-proxy.ts'
import { buildExternalNativeRtcFactory } from 'ref-native'
import { RtcDataChannelTransport } from '@ds-harness-remote/webrtc'
import { runTrials } from './workload.mjs'

async function own(handler, receive) {
  const create = createIsolatedPeerFactory([])
  const a = Promise.withResolvers(), b = Promise.withResolvers()
  const [client, host] = await Promise.all([
    create({ message: receive, open: a.resolve, close: () => a.reject(Error('controller closed')) }),
    create({ message: handler, open: b.resolve, close: () => b.reject(Error('host closed')) }),
  ])
  await client.accept(await host.answer(await client.offer()))
  await Promise.all([a.promise, b.promise])
  assert.ok(['lan', 'p2p'].includes(client.route))
  return { client, host }
}

async function remote(handler, receive) {
  const factory = buildExternalNativeRtcFactory(process.execPath, fileURLToPath(import.meta.url))
  const client = new RtcDataChannelTransport({ factory, role: 'initiator', iceServers: [],
    onSignal: signal => host.handleSignal(signal) })
  const host = new RtcDataChannelTransport({ factory, role: 'responder', iceServers: [],
    onSignal: signal => client.handleSignal(signal) })
  client.onMessage(receive)
  host.onMessage(handler)
  await Promise.all([host.connect(), client.connect()])
  return { client, host }
}

function setup(connectPeers) {
  return reply => ({
    async connect() {
      const children = []
      const monitor = ({ process }) => children.push(process)
      const events = channel('child_process')
      const pending = new Map()
      const idOf = data => Number.parseInt(Buffer.from(data).toString('ascii', 0, 12), 10)
      function handle(data) {
        const id = idOf(data)
        assert.equal(data.length, 200)
        Promise.resolve(host.send(Buffer.from(reply(id)))).catch(pending.get(id).reject)
      }
      function receive(data) {
        const id = idOf(data)
        const item = pending.get(id)
        assert.ok(item)
        pending.delete(id)
        item.resolve(Buffer.from(data).toString('utf8'))
      }
      events.subscribe(monitor)
      const { client, host } = await connectPeers(handle, receive).finally(() => events.unsubscribe(monitor))
      function checkNative() {
        assert.equal(children.length, 2)
        assert.ok(children.every(child => child.pid && child.exitCode === null && child.signalCode === null))
      }
      checkNative()
      return {
        async request(id) {
          const result = Promise.withResolvers()
          pending.set(id, result)
          await client.send(Buffer.from((id + '/').padEnd(200, '.')))
          return result.promise
        },
        async close() {
          checkNative()
          assert.equal(pending.size, 0)
          await Promise.all([client.close(), host.close()])
        },
      }
    },
    stop() {},
  })
}
await runTrials(setup(own), setup(remote), 16384)
