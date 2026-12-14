import { describe, expect, it } from 'vitest';
import { bytesToBinaryString } from './flasher';

describe('bytesToBinaryString', () => {
  it('preserves arbitrary byte values without UTF-8 conversion', () => {
    expect(bytesToBinaryString(new Uint8Array([0, 127, 128, 255]))).toBe('\x00\x7f\x80\xff');
  });
});
