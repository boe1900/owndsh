import { describe, expect, it } from 'vitest';
import { formatTokenCapacity, parseTokenCapacity, TOKEN_CAPACITY_ERROR } from './token-capacity';

describe('token capacity', () => {
  it('uses Harness decimal K/M units', () => {
    expect(parseTokenCapacity('256K')).toBe(256_000);
    expect(parseTokenCapacity('1M')).toBe(1_000_000);
    expect(parseTokenCapacity(' 32K ')).toBe(32_000);
    expect(parseTokenCapacity('32768')).toBe(32_768);
    expect(parseTokenCapacity('   ')).toBeUndefined();
    expect(formatTokenCapacity(128_000)).toBe('128K');
    expect(formatTokenCapacity(32_768)).toBe('32768');
    expect(formatTokenCapacity(1_000.5)).toBe('1000.5');
    expect(formatTokenCapacity(-1_000)).toBe('-1000');
    expect(() => parseTokenCapacity('32 K')).toThrow(TOKEN_CAPACITY_ERROR);
    expect(() => parseTokenCapacity('256KiB')).toThrow(TOKEN_CAPACITY_ERROR);
  });
});
