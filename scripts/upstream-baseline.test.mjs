import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeRepositoryUrl,
  validateDesktopHarnessAlignment,
  validateDesktopLock,
  validateHarnessLock,
} from './upstream-baseline.mjs'

const COMMIT = '7180b529776834fee912113b23f0bd7a387a8222'

test('validateHarnessLock requires both release version and exact commit', () => {
  assert.equal(
    validateHarnessLock({
      repository: 'https://example.com/harness.git',
      version: '0.1.0-rc.5',
      commit: COMMIT,
    }).commit,
    COMMIT,
  )
  assert.throws(
    () =>
      validateHarnessLock({
        repository: 'https://example.com/harness.git',
        commit: COMMIT,
      }),
    /missing version/,
  )
})

test('Desktop lock owns the exact Harness baseline', () => {
  const harness = {
    repository: 'https://example.com/harness.git',
    version: '0.1.1-rc.2',
    commit: COMMIT,
    derivedFrom: 'dsh-desktop.lock.json#harness',
  }
  const desktop = validateDesktopLock({
    repository: 'https://example.com/desktop.git',
    version: '2.0.3',
    commit: COMMIT,
    license: 'MIT',
    harness: { repository: harness.repository, version: harness.version, commit: harness.commit },
  })

  assert.doesNotThrow(() => validateDesktopHarnessAlignment(desktop, harness))
  assert.throws(
    () => validateDesktopHarnessAlignment(desktop, { ...harness, version: 'different' }),
    /Harness version differs/,
  )
})

test('normalizeRepositoryUrl ignores transport-only suffix differences', () => {
  assert.equal(
    normalizeRepositoryUrl('https://example.com/repository.git/'),
    'https://example.com/repository',
  )
})
