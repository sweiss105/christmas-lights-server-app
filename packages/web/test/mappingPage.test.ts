import { describe, expect, it } from 'vitest';
import type { Dot, MarkerColour } from '@xmas/engine/mapping';
import { cameraProblem, describeDots, dotLine, pickWidest } from '../src/mappingPage/trial';

const dot = (colour: MarkerColour, over: Partial<Dot> = {}): Dot => ({ x: 0, y: 0, size: 9, peak: 150, rgb: [0, 0, 0], colour, burnt: 0, ...over });

describe('the /mapping page', () => {
  it('describes what was found', () => {
    expect(describeDots([])).toBe('No dots found.');
    expect(describeDots([dot('red')])).toBe('1 dot: 1 red');
    expect(describeDots(['white', 'blue', 'unknown', 'blue', 'red', 'green'].map((c) => dot(c as MarkerColour)))).toBe('6 dots: 2 blue, 1 green, 1 red, 1 white, 1 unknown');
  });

  it('says how bright each dot is', () => {
    expect(dotLine(dot('blue', { peak: 200 }), 0)).toBe('1 blue · bright');
    expect(dotLine(dot('red', { peak: 89 }), 1)).toBe('2 red · dim');
    expect(dotLine(dot('green', { peak: 90 }), 2)).toBe('3 green · medium');
    expect(dotLine(dot('white', { peak: 255, burnt: 0.31 }), 3)).toBe('4 white · bright · burnt out');
  });

  it('puts camera errors in words', () => {
    expect(cameraProblem(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toMatch(/camera is blocked/i);
    expect(cameraProblem(Object.assign(new Error('x'), { name: 'NotFoundError' }))).toBe('No camera found on this device.');
    expect(cameraProblem(new Error('boom'))).toBe('boom');
    expect(cameraProblem('odd')).toBe('The camera could not be opened.');
  });

  it('starts on the widest back camera', () => {
    const cams = [{ deviceId: 'a', label: 'Back Triple Camera' }, { deviceId: 'b', label: 'Back Ultra Wide Camera' }, { deviceId: 'c', label: 'Back Telephoto Camera' }];
    expect(pickWidest(cams)).toBe('b');
    expect(pickWidest([cams[0]!, cams[2]!])).toBe(''); // none is an ultra wide: the default camera, zoomed out
    expect(pickWidest([])).toBe('');
  });
});
