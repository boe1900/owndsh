import { connect, createServer } from 'node:net'
import { once } from 'node:events'

// Delay TCP payloads (including the WS upgrade) equally in both directions.
// Timers overlap, so a long response does not pay a full RTT per chunk.
// Four crossings per round trip. The endpoints and database stay on localhost.
export async function delayedPort(port) {
  const wait = Number(process.env.LEG_MS || 0)
  if (!wait) return { port, close() {} }
  const sockets = new Set()
  const server = createServer({ allowHalfOpen: true }, downstream => {
    const upstream = connect({ host: '127.0.0.1', port, allowHalfOpen: true })
    for (const [src, dest] of [[downstream, upstream], [upstream, downstream]]) {
      sockets.add(src)
      src.setNoDelay()
      src.on('data', chunk => {
        setTimeout(() => {
          if (!dest.destroyed && !dest.write(chunk)) src.pause()
        }, wait)
      })
      dest.on('drain', () => src.resume())
      src.on('end', () => setTimeout(() => dest.end(), wait))
      src.on('error', () => dest.destroy())
      src.on('close', () => sockets.delete(src))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
