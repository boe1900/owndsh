import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const upstream = resolve(process.argv[2])
const fromBundle = createRequire(new URL('../../packages/bundle/package.json', import.meta.url))
const fromRemote = createRequire(resolve(upstream, 'packages/protocol/package.json'))
const entry = process.argv[4] === 'rtc' ? 'rtc.mjs' : 'gateway.mjs'
await build({
  entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
  outfile: resolve(process.argv[3]), platform: 'node', bundle: true, format: 'esm', target: 'node24',
  banner: { js: "import { createRequire as moduleRequire } from 'node:module'; const require = moduleRequire(import.meta.url)" },
  alias: {
    'ref-native': resolve(upstream, 'packages/plugin/src/native-rtc-helper.ts'),
    'ref-app': resolve(upstream, 'apps/server/src/server.ts'),
    'ref-host': resolve(upstream, 'packages/plugin/src/server-connection.ts'),
    'ref-client': resolve(upstream, 'packages/plugin/src/client-secure-transport.ts'),
    '@ds-harness-remote/protocol': resolve(upstream, 'packages/protocol/dist'),
    '@ds-harness-remote/crypto': resolve(upstream, 'packages/crypto/dist/index.js'),
    '@ds-harness-remote/webrtc': resolve(upstream, 'packages/webrtc/src/index.ts'),
    'ds-harness-remote-p2p': resolve(upstream, 'packages/p2p/src/index.ts'),
    '@deepseek-ai/schemastery': fromBundle.resolve('@deepseek-ai/schemastery'),
    'ws': fromBundle.resolve('ws'), 'zod': fromRemote.resolve('zod'),
  },
  define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' },
})
