// Bundle both implementations into the same file so each fresh process loads
// the same dependency graph. No source changes to either implementation.
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const upstream = resolve(process.argv[2])
const fromBundle = createRequire(new URL('../../packages/bundle/package.json', import.meta.url))
await build({
  entryPoints: [fileURLToPath(new URL('run.mjs', import.meta.url))],
  outfile: resolve(process.argv[3]), bundle: true, platform: 'node', format: 'cjs', target: 'node24',
  alias: {
    'bench-crypto': resolve(upstream, 'packages/crypto/dist/index.js'),
    'bench-protocol': resolve(upstream, 'packages/protocol/dist/index.js'),
    'bench-pacing': resolve(upstream, 'packages/webrtc/src/websocket-backpressure.ts'),
    ws: fromBundle.resolve('ws'),
  },
  define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' },
})
