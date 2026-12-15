import { expect, it } from 'vitest'
import { NoiseSession, generateNoiseKeyPair } from '@owndsh/remote-core'
import vector from '../../../../contracts/remote/crypto-vectors.json' with { type: 'json' }
import { nodeNoise } from '../src/remote/node-noise.js'

const decode = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'))
it.each([true, false])('matches the published Noise IK vector across runtimes (native initiator %s)', nativeFirst => {
  expect(nodeNoise).toBeDefined()
  const a = generateNoiseKeyPair(decode(vector.init_static)), b = generateNoiseKeyPair(decode(vector.resp_static))
  const make = (initiator: boolean) => new NoiseSession({
    initiator, local: initiator ? a : b, remote: (initiator ? b : a).publicKey,
    acceleration: initiator === nativeFirst ? nodeNoise : undefined,
    prologue: decode(initiator ? vector.init_prologue : vector.resp_prologue),
    random: () => decode(initiator ? vector.init_ephemeral : vector.resp_ephemeral),
  })
  const client = make(true), host = make(false)
  for (const [i, item] of vector.messages.entries()) {
    const [tx, rx] = i % 2 ? [host, client] : [client, host]
    const plain = decode(item.payload)
    const data = i < 2 ? tx.writeHandshake(plain) : tx.encrypt(plain)
    expect(data).toEqual(decode(item.ciphertext))
    expect(i < 2 ? rx.readHandshake(data) : rx.decrypt(tx.sendingCounter() - 1, data)).toEqual(plain)
  }
  const [tx, rx] = nativeFirst ? [host, client] : [client, host]
  expect(() => tx.encrypt(new Uint8Array(65_520))).toThrow("ENT_REMOTE_FRAME_LIMIT")
  const bytes = new Uint8Array(65_519).fill(42)
  expect(Buffer.from(rx.decrypt(tx.sendingCounter(), tx.encrypt(bytes))).equals(bytes)).toBe(true)
  const seq = tx.sendingCounter(), altered = tx.encrypt(bytes)
  altered[altered.length - 1] = altered.at(-1)! ^ 1
  expect(() => rx.decrypt(seq, altered)).toThrow()
  expect(rx.complete).toBe(false)
})
