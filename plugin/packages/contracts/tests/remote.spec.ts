import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodeRemoteRelayFrame, parseRemoteRelayFrame, remoteProtocolSha256, zRemoteControlFrame } from '../src/remote.js'

const fixture = async (name: string) => JSON.parse(await readFile(resolve(process.cwd(), '../../../contracts/remote/fixtures', name), 'utf8')) as unknown
const linkId = 'rln_01J8K8M4QJ9K4Y5W8R1T2P3N4M'

describe('Remote v1 control and binary relay fixtures', () => {
  it('keeps the wire identity in sync with the server and handshake', async () => {
    const wire = await readFile(resolve(process.cwd(), '../../../contracts/remote/wire.txt'))
    expect(remoteProtocolSha256).toBe(createHash('sha256').update(wire).digest('hex'))
    const java = await readFile(resolve(process.cwd(), '../../../server/owndsh-modules/owndsh-enterprise/src/main/java/com/owndsh/enterprise/remote/RemoteProtocol.java'), 'utf8')
    expect(java).toContain(`PROTOCOL_SHA256 = "${remoteProtocolSha256}"`)
    expect(zRemoteControlFrame.parse(await fixture('hello.valid.json')).payload).toMatchObject({ protocolSha256: remoteProtocolSha256 })
  })

  it('distinguishes role bindings from the issued relay lease', () => {
    const base = { v: 1, id: 'rf_01ARZ3NDEKTSV4RRFFQ69G5FAV', ts: 0 }
    const bindingId = crypto.randomUUID()
    const attach = { deviceId: '1', role: 'controller', linkId, protocolSha256: remoteProtocolSha256 }
    const valid = (type: string, payload: unknown) => zRemoteControlFrame.safeParse({ ...base, type, payload }).success
    expect(valid('relay.attach', { ...attach, bindingId })).toBe(true)
    expect(valid('relay.attach', { ...attach, leaseId: bindingId })).toBe(false)
    expect(valid('relay.ready', { linkId })).toBe(false)
    expect(valid('relay.ready', { linkId, bindingId, expiresAt: 100 })).toBe(false)
    expect(valid('relay.ready', { linkId, leaseId: crypto.randomUUID(), expiresAt: 100 })).toBe(true)
  })

  it('only accepts close as a JSON relay frame', async () => {
    const close = await fixture('relay.valid.json')
    expect(encodeRemoteRelayFrame(parseRemoteRelayFrame(close))).toBe(JSON.stringify(close))
    expect(() => parseRemoteRelayFrame({ v: 1, kind: 'data', linkId, seq: 7, payload: 'AAECAwQ=' })).toThrow()
    expect(zRemoteControlFrame.safeParse(await fixture('error.invalid.json')).success).toBe(false)
  })

  it('matches the Netty binary fixture and respects offsets of pooled buffers', () => {
    const payload = Uint8Array.from({ length: 17 }, (_, i) => i)
    const frame = { v: 1, kind: 'data', linkId, seq: 7, payload } as const
    const golden = new Uint8Array([0x4f, 2, ...new TextEncoder().encode(linkId), 0, 0, 0, 0, 0, 0, 0, 7, ...payload])
    expect(encodeRemoteRelayFrame(frame)).toEqual(golden)
    expect(parseRemoteRelayFrame(new Uint8Array([1, ...golden, 9]).subarray(1, -1))).toEqual(frame)
    const max = { ...frame, seq: Number.MAX_SAFE_INTEGER, payload: new Uint8Array(65_536) }
    const parsed = parseRemoteRelayFrame(encodeRemoteRelayFrame(max))
    expect(parsed.seq).toBe(max.seq)
    expect(parsed.kind === 'data' && parsed.payload.length).toBe(65_536)
  })

  it('rejects wrong headers, unsafe sequences, truncated or oversized records', () => {
    const bytes = new Uint8Array([0x4f, 2, ...new TextEncoder().encode(linkId), ...new Uint8Array(25)])
    for (const index of [0, 1, 2, 31, 32, 33]) {
      const packet = bytes.slice()
      packet[index] = 0xff
      expect(() => parseRemoteRelayFrame(packet)).toThrow()
    }
    expect(() => parseRemoteRelayFrame(bytes.subarray(1))).toThrow()
    const oversized = new Uint8Array(40 + 65_537)
    oversized.set(bytes)
    expect(() => parseRemoteRelayFrame(oversized)).toThrow()
  })
})
