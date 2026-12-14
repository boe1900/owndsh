import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUuid } from './crypto';

afterEach(() => vi.unstubAllGlobals());

describe('HTTP UUID generation', () => {
  it.each([
    [0, '00000000-0000-4000-8000-000000000000'],
    [255, 'ffffffff-ffff-4fff-bfff-ffffffffffff']
  ] as const)('uses secure random bytes and sets UUID v4 bits for %i', (byte, expected) => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(byte));
    vi.stubGlobal('crypto', { getRandomValues });
    expect(randomUuid()).toBe(expected);
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(getRandomValues.mock.calls[0][0].length).toBe(16);
  });
});
