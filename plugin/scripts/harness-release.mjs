import { readFile } from 'node:fs/promises'

export const harnessLock = {
  version: '0.3.0-rc.1',
  commit: 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87',
}
export const bundleVersion = JSON.parse(await readFile(new URL('../packages/bundle/package.json', import.meta.url), 'utf8')).version
