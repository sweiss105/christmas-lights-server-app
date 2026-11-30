import { describe, expect, it } from 'vitest';
import { loopFrame, rgbToRgba, sizeFromScale, toMm, toTenth } from '../src/screenGizmoMath';

describe('screen gizmo maths', () => {
  it('turns a scale into a size, clamped to 0.05..50 m and rounded to a millimetre', () => {
    expect(sizeFromScale(2, 1.5)).toBe(3);
    expect(sizeFromScale(2, 0.001)).toBe(0.05);
    expect(sizeFromScale(20, 10)).toBe(50);
    expect(sizeFromScale(1, 1.23456)).toBe(1.235);
  });
  it('rounds metres to mm and degrees to tenths', () => {
    expect(toMm(1.23456)).toBe(1.235);
    expect(toTenth(12.34)).toBe(12.3);
    expect(Object.is(toTenth(-0.01), -0)).toBe(false);
  });
  it('loops a clip by effect time', () => {
    expect(loopFrame(0, 10, 30)).toBe(0);
    expect(loopFrame(0.55, 10, 30)).toBe(5);
    expect(loopFrame(3.1, 10, 30)).toBe(1);
    expect(loopFrame(-0.1, 10, 30)).toBe(29);
    expect(loopFrame(5, 10, 0)).toBe(0);
  });
  it('widens RGB to opaque RGBA', () => {
    const out = new Uint8Array(8);
    rgbToRgba(new Uint8Array([1, 2, 3, 4, 5, 6]), out);
    expect(Array.from(out)).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });
});
