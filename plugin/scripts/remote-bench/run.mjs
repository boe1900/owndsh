import { listen } from './link.mjs'
import { soak } from './load.mjs'
import { measure } from './matrix.mjs'

const [mode, variant, n] = process.argv.slice(2)
const report = data => console.log(JSON.stringify({ mode, variant, n: Number(n), ...data }))
async function main() {
  const server = await listen()
  try {
    if (mode === 'soak') return await soak(server, variant, Number(n), report)
    return await measure(server, variant, mode, Number(n))
  } finally { server.close() }
}
const watchdog = setTimeout(() => { report({ error: 'timeout', ok: false }); process.exit(1) },
  mode === 'soak' ? (Number(n) + 30) * 1000 : 90000)
main().then(result => report({ ...result, ok: true }), error => {
  report({ error: String(error), ok: false }); console.error(error); process.exitCode = 1
}).finally(() => clearTimeout(watchdog))
