import { MAX_REMOTE_UPLOAD_BYTES, type DshFetchInit } from '@owndsh/remote-core'
import type { WorkspaceCatalog } from './dsh-policy.js'

export const UPLOAD_PATH = '/api/session/uploadFileBinary'
const names = new Set(['sessionId', 'name', 'mediaType'])
const mediaTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export function uploadStream(catalog: WorkspaceCatalog, url: URL, init: DshFetchInit, signal: AbortSignal): ReadableStream<Uint8Array> {
  const keys = [...url.searchParams.keys()]
  const session = url.searchParams.get('sessionId')
  const name = url.searchParams.get('name')
  const mediaType = url.searchParams.get('mediaType')
  if (init.method !== 'POST' || !init.body || new Headers(init.headers).get('content-type') !== 'application/octet-stream'
    || url.pathname !== UPLOAD_PATH || keys.some(key => !names.has(key)) || new Set(keys).size !== keys.length
    || !session || session.length > 1024 || /[\u0000-\u001f\u007f]/u.test(session)
    || !catalog.list().some(workspace => workspace.sessionIds.includes(session))
    || (name !== null && (!name.trim() || name.length > 255 || name === '.' || name === '..' || /[\\/\u0000-\u001f\u007f]/u.test(name)))
    || (mediaType !== null && !mediaTypes.has(mediaType))) throw new Error('ENT_REMOTE_DENIED')

  // DSH owns attachment storage and receipt issuance. Forward only bounded raw bytes.
  let received = 0
  return init.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (received > MAX_REMOTE_UPLOAD_BYTES) throw new Error('ENT_REMOTE_LIMIT')
      controller.enqueue(chunk)
    },
  }), { signal })
}

// rc.1 serves bounded, versioned media with a known length and may ignore Range.
// Slice only its authorized response, without opening another path or buffering another copy.
export async function mediaRange(response: Response, request: Request): Promise<Response> {
  const length = response.headers.get('content-length')
  const size = Number(length)
  if (response.status !== 200 || !length || !Number.isSafeInteger(size) || size < 0) return response
  const headers = new Headers(response.headers)
  headers.set('accept-ranges', 'bytes')
  const range = request.headers.get('range')
  if (request.method !== 'GET' || !range || !response.body) return new Response(response.body, { status: 200, headers })
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
  const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]))
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    await response.body.cancel()
    return new Response(null, { status: 416, headers: { 'accept-ranges': 'bytes', 'content-range': `bytes */${size}` } })
  }
  headers.set('content-range', `bytes ${start}-${end}/${size}`)
  headers.set('content-length', String(end - start + 1))
  let offset = 0
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const from = Math.max(start - offset, 0)
      const to = Math.min(end + 1 - offset, chunk.length)
      if (from < to) controller.enqueue(chunk.subarray(from, to))
      offset += chunk.length
      if (offset > end) controller.terminate()
    },
    flush() { if (offset <= end) throw new Error('ENT_REMOTE_TRUNCATED') },
  }), { signal: request.signal })
  return new Response(body, { status: 206, headers })
}
