import { createCipheriv, createDecipheriv, getCiphers } from 'node:crypto'
import type { NoiseAcceleration } from '@owndsh/remote-core'

// Noise owns the keys, counters and transcript. Only delegate the ChaChaPoly
// primitive to OpenSSL. A failed tag always aborts this session.
const algorithm = 'chacha20-poly1305'
const options = { authTagLength: 16 } as const

function iv(counter: bigint): Buffer {
  const nonce = Buffer.alloc(12)
  nonce.writeBigUInt64LE(counter, 4)
  return nonce
}

export const nodeNoise: NoiseAcceleration | undefined = getCiphers().includes(algorithm) ? {
  encrypt(key, nonce, ad, plain, out) {
    const cipher = createCipheriv(algorithm, key, iv(nonce), options)
    cipher.setAAD(ad, { plaintextLength: plain.length })
    const data = cipher.update(plain)
    if (cipher.final().length || data.length !== plain.length) throw new Error('ENT_REMOTE_NOISE_PROVIDER')
    out.set(data)
    out.set(cipher.getAuthTag(), data.length)
  },
  decrypt(key, nonce, ad, bytes, out) {
    const size = bytes.length - options.authTagLength
    if (size < 0) throw new Error('ENT_REMOTE_NOISE_PROVIDER')
    const cipher = createDecipheriv(algorithm, key, iv(nonce), options)
    cipher.setAAD(ad, { plaintextLength: size })
    cipher.setAuthTag(bytes.subarray(size))
    const data = cipher.update(bytes.subarray(0, size))
    try {
      if (cipher.final().length || data.length !== size) throw new Error('ENT_REMOTE_NOISE_PROVIDER')
      out.set(data)
    } finally { data.fill(0) }
  },
} : undefined
