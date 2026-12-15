import { delayedPort } from './latency.mjs'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createRemoteServer } from 'ref-app'
import { HostServerConnection } from 'ref-host'
import { ClientSecureTransport } from 'ref-client'
import { generateKeyPair } from '@ds-harness-remote/crypto'
import { RelayTransport } from '@ds-harness-remote/webrtc'
import { createRpcRequest, createRpcResponse, encodeMessage, decodeMessage } from '@ds-harness-remote/protocol'
import WebSocket from 'ws'

const account = 'bench@example.test'
export async function serve() {
  const dir = await mkdtemp(join(tmpdir(), 'relay-benchmark-'))
  const password = randomUUID()
  const app = createRemoteServer({ account, password, dataFile: join(dir, 'state.json'), publicUrl: 'http://localhost:8080' })
  try {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    process.send({ port: app.server.address().port, password })
    await once(process, 'disconnect')
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
}

export async function setupRemote(reply) {
  const child = fork(fileURLToPath(import.meta.url), ['serve'], { silent: true })
  child.stderr.pipe(process.stderr)
  child.stdout.resume()
  const { port, password } = (await once(child, 'message'))[0]
  const baseUrl = 'http://127.0.0.1:' + port
  const proxy = await delayedPort(port)
  const entry = 'http://127.0.0.1:' + proxy.port
  async function api(path, body, token) {
    const response = await fetch(baseUrl + '/api/v1' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    })
    assert.equal(response.status, 200, 'fixture ' + path + ' returned ' + response.status)
    return await response.json()
  }
  const { token } = await api('/auth/login', { email: account, password })
  async function register(role) {
    const keys = generateKeyPair()
    const device = { deviceId: randomUUID(), identityKey: keys.publicKey, role, name: 'test-' + role, platform: 'linux', clientVersion: '0.6.11' }
    const result = await api('/devices/register', { v: 1, device }, token)
    return { ...device, ...keys, accessToken: result.accessToken }
  }
  const host = await register('host'), client = await register('client')
  let accepted = 0, pin
  const pending = new Map()
  const controller = {
    async accept(channel) {
      accepted++
      channel.onMessage(message => {
        const { id, payload } = message
        void channel.send(createRpcResponse(id, reply(payload.params.index))).catch(error => {
          for (const entry of pending.values()) entry.reject(error)
        })
      })
    },
    async close() {}, async closeConnection() {},
  }
  const logger = { debug() {}, info() {}, warn: msg => console.error(msg), error: msg => console.error(msg) }
  const connection = new HostServerConnection(
    { enabled: true, forceRelay: true, reconnect: { enabled: false } }, host,
    { trustedPeer: () => pin, trustPeer: async value => pin = value },
    { baseUrl: entry, discoverHostGateway: async () => undefined, authenticate: async () => host,
      forgetHostGateway: async () => {}, deviceFor: id => api('/devices/' + id, undefined, host.accessToken) },
    controller, logger, url => new WebSocket(url, { perMessageDeflate: false }),
  )
  connection.start()
  for (let i = 0; i < 200 && !connection.isOnline(); i++) await delay(50)
  assert.ok(connection.isOnline(), 'host offline')
  return {
    async connect() {
      const relay = new RelayTransport(entry.replace('http:', 'ws:') + '/ws/v1/connect', {
        role: 'client', deviceId: client.deviceId, accessToken: client.accessToken, targetDeviceId: host.deviceId,
      })
      const secure = new ClientSecureTransport(relay, client, host)
      secure.onMessage(data => {
        const message = decodeMessage(data)
        const entry = pending.get(message.payload.requestId)
        assert.ok(entry)
        pending.delete(message.payload.requestId)
        entry.resolve(message.payload.result)
      })
      const initial = accepted
      await secure.connect()
      assert.equal(accepted, initial + 1)
      return {
        async request(index) {
          const command = createRpcRequest('harness.api.call', { index })
          const r = Promise.withResolvers()
          pending.set(command.id, r)
          await secure.send(encodeMessage(command))
          return await r.promise
        },
        close: () => secure.close(),
      }
    },
    async stop() {
      await connection.stop()
      proxy.close()
      const exit = once(child, 'exit')
      child.disconnect()
      await exit
    },
  }
}
