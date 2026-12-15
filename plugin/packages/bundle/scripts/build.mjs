import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LIB_ROOT = resolve(PACKAGE_ROOT, 'lib')
const CLIENT_MODULE_ID = 'owndsh-plugin'

await rm(LIB_ROOT, { force: true, recursive: true })
await mkdir(LIB_ROOT, { recursive: true })

execFileSync('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json'], {
  cwd: PACKAGE_ROOT,
  stdio: 'inherit',
})

await build({
  absWorkingDir: PACKAGE_ROOT,
  bundle: true,
  entryPoints: { index: 'src/index.ts', 'peer-worker': 'src/remote/peer-worker.ts', 'peer-native': 'src/remote/peer-native.ts' },
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-app-boot',
    '@deepseek-ai/dsh-credentials',
    '@deepseek-ai/dsh-credentials-local',
    '@deepseek-ai/dsh-api-gateway',
    '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-host-webserver',
    '@deepseek-ai/dsh-llm',
    '@deepseek-ai/dsh-llm-pi-ai',
    '@deepseek-ai/dsh-settings',
    '@deepseek-ai/schemastery',
    'https-proxy-agent',
    '@roamhq/wrtc',
    'werift',
    'ws',
    'yaml',
  ],
  format: 'esm',
  outdir: 'lib',
  platform: 'node',
  sourcemap: true,
  target: 'node24',
})

await build({
  absWorkingDir: PACKAGE_ROOT,
  banner: {
    js: `window.__ModuleLoader__.load({ id: '${CLIENT_MODULE_ID}', factory: (require) => { var module = { exports: {} }; var exports = module.exports;`,
  },
  bundle: true,
  entryPoints: ['../ui/src/client.tsx'],
  external: [
    'react', 'react-dom',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-package-manifest',
  ],
  footer: { js: 'return module.exports } })' },
  format: 'cjs',
  outfile: 'lib/client.js',
  platform: 'browser',
  sourcemap: true,
  target: ['chrome120', 'safari17'],
})

// The Host loads one lazy-CJS file. Inline the CSS emitted by esbuild so the
// published bundle cannot silently omit the page's module stylesheet.
const clientPath = resolve(LIB_ROOT, 'client.js')
const clientCssPath = resolve(LIB_ROOT, 'client.css')
const clientCss = (await readFile(clientCssPath, 'utf8')).replace(/\n?\/\*# sourceMappingURL=.*\*\/\s*$/, '')
const cssInjection = `;(() => { if (typeof document === 'undefined') return; const id = 'owndsh-plugin-client'; if (document.querySelector('style[data-plugin-css="' + id + '"]') !== null) return; const style = document.createElement('style'); style.dataset.pluginCss = id; style.textContent = ${JSON.stringify(clientCss)}; (document.head ?? document.documentElement).appendChild(style) })()\n`
await writeFile(clientPath, cssInjection + await readFile(clientPath, 'utf8'))
await rm(clientCssPath, { force: true })
await rm(`${clientCssPath}.map`, { force: true })
