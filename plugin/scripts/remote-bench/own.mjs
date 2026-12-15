import { delayedPort } from './latency.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { SecureDshLink, generateNoiseKeyPair, encodeKey, remoteFrameId } from '../../packages/remote-core/lib/index.js'
import { RemoteServerConnection } from '../../packages/bundle/src/remote/server-connection.ts'
import { createNodeRemoteSocketFactory } from '../../packages/bundle/src/remote/node-socket-factory.ts'
import { nodeNoise } from '../../packages/bundle/src/remote/node-noise.ts'

export async function setupOwn(reply) {
  const java = spawn('java', ['-cp', process.env.BENCH_CLASSPATH, 'com.owndsh.enterprise.remote.BenchGateway'],
    { stdio: ['pipe', 'pipe', 'inherit'] })
  const ready = Promise.withResolvers()
  let issued
  const exited = once(java, 'exit')
  java.on('exit', () => {
    ready.reject(Error('gateway stopped'))
    issued?.reject(Error('gateway stopped'))
  })
  createInterface({ input: java.stdout }).on('line', line => {
    if (line.startsWith('READY ')) ready.resolve(line.split(' ').slice(1))
    if (line.startsWith('ISSUED ')) issued.resolve(line.split(' ').slice(1))
  })
  const [port, hostLogin, clientLogin] = await ready.promise
  const proxy = await delayedPort(Number(port))
  const url = 'ws://127.0.0.1:' + proxy.port + '/remote/ws/v1'
  const hostKey = generateNoiseKeyPair(), hostPublicKey = encodeKey(hostKey.publicKey)
  const hostDeviceId = '9001001', capabilities = ['remote.connect', 'host.describe']
  const factory = createNodeRemoteSocketFactory()
  const common = { hostDeviceId, hostPublicKey, acceleration: nodeNoise, serverNow: Date.now }
  let host
  const hc = new RemoteServerConnection({
    onFrame(f) {
      if (f.type !== 'connect.request') return host?.control(f, hc)
      const { linkId, controllerId, controllerPublicKey } = f.payload
      host = new SecureDshLink({ ...common, linkId, controllerId, controllerPublicKey, role: 'host',
        connection: hc, localKey: hostKey, closed() {},
        openCarrier: async () => ({
          async fetch(path) {
            const index = Number(new URL(path, 'http://localhost').searchParams.get('index'))
            return new Response(reply(index))
          },
          close() {},
        }),
      })
      host.control(f, hc)
    },
    onRelay: f => host?.relay(f, hc),
    onState: (state, cause) => { if (state === 'CLOSED') host?.socketClosed(hc, cause) },
  })
  await hc.connect(url, hostLogin, factory, new AbortController().signal,
    { deviceId: hostDeviceId, role: 'host', publicKey: hostPublicKey, capabilities })
  const online = () => hc.sendPresence('READY', capabilities, true)
  online()
  const heartbeat = setInterval(online, 15000)
  heartbeat.unref()
  await delay(1500)
  return {
    async connect(mark) {
      const clientKey = generateNoiseKeyPair(), controllerPublicKey = encodeKey(clientKey.publicKey)
      const controllerId = remoteFrameId('ctl')
      mark('keyMs')
      issued = Promise.withResolvers()
      java.stdin.write('TICKET ' + controllerId + ' ' + controllerPublicKey + '\n')
      const [linkId, ticket] = await issued.promise
      mark('ticketMs')
      let client
      const cc = new RemoteServerConnection({
        onFrame: f => client?.control(f, cc),
        onRelay: f => client?.relay(f, cc),
        onState: (state, cause) => { if (state === 'CLOSED') client?.socketClosed(cc, cause) },
      })
      client = new SecureDshLink({ ...common, linkId, controllerId, controllerPublicKey,
        role: 'controller', localKey: clientKey, connection: cc, closeControl: () => cc.close(), closed() {} })
      await cc.connect(url, clientLogin, factory, new AbortController().signal,
        { deviceId: controllerId, role: 'controller', publicKey: controllerPublicKey, capabilities }, () => client.request(ticket))
      mark('controlMs')
      assert.ok(cc.splitRelay && cc.relayOnly)
      await client.ready.promise
      return {
        async request(index) {
          const response = await client.fetch('/api/session/list?index=' + index, { method: 'GET', headers: {} })
          assert.equal(response.status, 200)
          return response.text()
        },
        close: () => client.close(),
      }
    },
    async stop() {
      clearInterval(heartbeat)
      host?.close()
      hc.close()
      proxy.close()
      java.stdin.end()
      await exited
    },
  }
}
