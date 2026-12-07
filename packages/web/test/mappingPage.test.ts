import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dot, MarkerColour } from '@xmas/engine/mapping';
import { api } from '../src/api';
import { cameraProblem, describeDots, dotLine, pickWidest, pictureSaver } from '../src/mappingPage/trial';

afterEach(() => vi.unstubAllGlobals());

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

  it('saving again after the dots failed does not upload the picture twice', async () => {
    const calls: string[] = [];
    let failDots = true;
    const save = pictureSaver({
      picture: async () => { calls.push('picture'); return 'a.jpg'; },
      dots: async (file) => { calls.push(`dots ${file}`); if (failDots) { failDots = false; throw new Error('offline'); } },
    });
    await expect(save()).rejects.toThrow('offline');
    expect(await save()).toBe('a.jpg');
    expect(calls).toEqual(['picture', 'dots a.jpg', 'dots a.jpg']);
    // A picture that failed to upload is tried again.
    let failPicture = true;
    const again = pictureSaver({ picture: async () => { if (failPicture) { failPicture = false; throw new Error('too big'); } return 'b.jpg'; }, dots: async () => {} });
    await expect(again()).rejects.toThrow('too big');
    expect(await again()).toBe('b.jpg');
  });

  it('a refused picture shows the server\'s reason', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'not a JPEG picture' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    await expect(api.saveSnapshot(new Blob(['x']), 'marker-test')).rejects.toThrow('not a JPEG picture');
    vi.stubGlobal('fetch', async () => new Response('<html>too large</html>', { status: 413 }));
    await expect(api.saveSnapshot(new Blob(['x']), 'marker-test')).rejects.toThrow('saving the picture failed (413)');
  });
});
