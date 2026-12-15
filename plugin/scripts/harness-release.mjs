import { readFile } from 'node:fs/promises'

export const harnessLock = {
  version: '0.3.0-rc.2',
  commit: '3c8592f5417a5cb74e52832ac656260f3a3b58ee',
}
export const bundleVersion = JSON.parse(await readFile(new URL('../packages/bundle/package.json', import.meta.url), 'utf8')).version
