import { describe, expect, it } from 'vitest';
import { nextStarts } from '../src/videoStarts';

describe('nextStarts', () => {
  it('a new scene starts every layer now', () => {
    expect(nextStarts({ a: 1, b: 2 }, ['a', 'b'], 9, true)).toEqual({ a: 9, b: 9 });
  });
  it('the same scene keeps known layers and starts a new one now', () => {
    expect(nextStarts({ a: 1 }, ['a', 'b'], 9, false)).toEqual({ a: 1, b: 9 });
  });
  it('drops layers that are gone', () => {
    expect(nextStarts({ a: 1, b: 2 }, ['b'], 9, false)).toEqual({ b: 2 });
  });
});
