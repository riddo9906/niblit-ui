import { describe, expect, it } from 'vitest';
import { toneFor } from '../config/tone';

describe('toneFor negation-first rules', () => {
  it('renders a FAIL / mismatch check as bad on the console page', () => {
    expect(toneFor('FAIL')).toBe('bad');
    expect(toneFor('mismatch')).toBe('bad');
    expect(toneFor('missing')).toBe('bad');
    expect(toneFor('missing file')).toBe('bad');
    expect(toneFor('bad')).toBe('bad');
    expect(toneFor('denied')).toBe('bad');
  });
});
