import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { EFFECTS, PackError, PackedVideo, buildLayout, buildPack, resolveParams, type Layout, type ScreenConfig, type Vec3, type VideoFrames } from '../src/index.js';

const T0 = 10;
const ctxFor = (video: VideoFrames | undefined) => ({ media: { video: () => video }, layerId: 'L', start: () => T0 });

function image(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...px(x, y), 255], (y * w + x) * 4);
  return new Uint8Array(jpeg.encode({ data, width: w, height: h }, 100).data);
}
const packed = (w: number, h: number, fps: number, frames: Uint8Array[]) => {
  const bytes = buildPack({ width: w, height: h, fps, frames: frames.length }, frames);
  return new PackedVideo({ size: bytes.length, read: (o, l) => bytes.subarray(o, o + l) });
};
// 2x1, fps 2: frame 0 = red | blue, frame 1 = green
const clip = () => packed(2, 1, 2, [image(2, 1, (x) => (x === 0 ? [255, 0, 0] : [0, 0, 255])), image(2, 1, () => [0, 255, 0])]);

const layoutFor = (positions: Vec3[], size: [number, number] = [2, 1]): Layout => buildLayout({
  controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: positions.length }],
  runs: [{ id: 'r', controller: 'c', start: 0, count: positions.length, positions }],
  screens: { s: { name: 'S', shape: 'flat', position: [0, 1, 0], rotation: [0, 0, 0], size, projection: 'straight', lights: { mode: 'covered' } } as ScreenConfig },
});
// With size [2,1] at (0,1,0): u = x/2 + .5, v = (y-1) + .5
const two = () => layoutFor([[-0.5, 1, 0], [0.5, 1, 0]]); // u = .25, .75; v = .5

function render(params: Record<string, unknown>, layout: Layout, video: VideoFrames | undefined, dt: number): number[] {
  const fn = EFFECTS.video!.create(resolveParams(EFFECTS.video!, { screen: 's', video: 'v', ...params }), layout, ctxFor(video));
  const out = new Float32Array(layout.count * 3);
  fn(T0 + dt, out);
  return Array.from(out);
}
const near = (got: number[], want: number[]) => want.forEach((w, i) => expect(Math.abs(got[i]! - w)).toBeLessThanOrEqual(0.06));

describe('video effect', () => {
  it('plays frames on the lights', () => {
    near(render({}, two(), clip(), 0), [1, 0, 0, 0, 0, 1]);
    near(render({}, two(), clip(), 0.5), [0, 1, 0, 0, 1, 0]);
  });

  it('playback: loop, hold, black', () => {
    near(render({ playback: 'loop' }, two(), clip(), 1), [1, 0, 0, 0, 0, 1]);
    near(render({ playback: 'hold' }, two(), clip(), 1), [0, 1, 0, 0, 1, 0]);
    near(render({ playback: 'black' }, two(), clip(), 1), [0, 0, 0, 0, 0, 0]);
  });

  it('speed and offset', () => {
    near(render({ speed: 2 }, two(), clip(), 0.25), [0, 1, 0, 0, 1, 0]);
    near(render({ offset: 0.5 }, two(), clip(), 0), [0, 1, 0, 0, 1, 0]);
  });

  it('brightness and saturation', () => {
    near(render({ brightness: 0.5 }, two(), clip(), 0), [0.5, 0, 0, 0, 0, 0.5]);
    const g = render({ saturation: 0 }, two(), clip(), 0);
    expect(g[0]).toBeCloseTo(0.2126, 1);
    expect(g[1]).toBeCloseTo(0.2126, 1);
    expect(g[5]).toBeCloseTo(0.0722, 1);
  });

  it('hue shift turns the colours round the colour wheel, leaving greys alone', () => {
    // clip frame 0: left light red, right light blue
    near(render({ hue: 0 }, two(), clip(), 0), [1, 0, 0, 0, 0, 1]);
    near(render({ hue: 120 }, two(), clip(), 0), [0, 1, 0, 1, 0, 0]); // red → green, blue → red
    near(render({ hue: -120 }, two(), clip(), 0), [0, 0, 1, 0, 1, 0]); // red → blue, blue → green
    near(render({ hue: 180 }, two(), clip(), 0), render({ hue: -180 }, two(), clip(), 0));
    const grey = packed(1, 1, 1, [image(1, 1, () => [128, 128, 128])]);
    near(render({ hue: 90 }, layoutFor([[0, 1, 0]]), grey, 0), [128 / 255, 128 / 255, 128 / 255]);
  });

  it('lights a byte as byte/255, like a Solid colour', () => {
    const v = packed(1, 1, 1, [image(1, 1, () => [128, 128, 128])]);
    const l = buildLayout({
      controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: 1 }],
      runs: [{ id: 'r', controller: 'c', start: 0, count: 1, positions: [[0, 1, 0]] }],
      screens: { s: { name: 'S', shape: 'flat', position: [0, 1, 0], rotation: [0, 0, 0], size: [1, 1], projection: 'straight', lights: { mode: 'covered' } } as ScreenConfig },
    });
    expect(Math.abs(render({}, l, v, 0)[0]! - 128 / 255)).toBeLessThanOrEqual(0.02);
  });

  it('fit: black bars; fill: crops the sides', () => {
    const wide = packed(4, 2, 1, [image(4, 2, () => [255, 255, 255])]);
    const sq = layoutFor([[0, 1.4, 0], [0, 1, 0]], [1, 1]); // v = .9 and .5
    near(render({ fit: 'fit' }, sq, wide, 0), [0, 0, 0, 1, 1, 1]);
    near(render({ fit: 'fill' }, sq, wide, 0), [1, 1, 1, 1, 1, 1]);
    // A left-to-right ramp: with fill the light at u=.1 reads x=.3 of the frame, with stretch x=.1.
    const ramp = packed(100, 50, 1, [image(100, 50, (x) => [Math.round((x * 255) / 99), 0, 0])]);
    const l = layoutFor([[-0.4, 1, 0]], [1, 1]); // u = .1, v = .5
    const lin = (px: number) => px / 255;
    expect(render({ fit: 'fill' }, l, ramp, 0)[0]).toBeCloseTo(lin(29.5 * 255 / 99), 1);
    expect(render({ fit: 'stretch' }, l, ramp, 0)[0]).toBeCloseTo(lin(9.5 * 255 / 99), 1);
  });

  it('fit with a portrait video: sides black, top of video at top of screen', () => {
    const tall = packed(2, 4, 1, [image(2, 4, (_, y) => (y < 2 ? [255, 0, 0] : [0, 0, 255]))]);
    const l = layoutFor([[-0.8, 1, 0], [0, 1.4, 0], [0, 0.6, 0]]); // u=.1; top; bottom
    const o = render({ fit: 'fit' }, l, tall, 0);
    near(o, [0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });

  it('renders black without throwing for missing things', () => {
    expect(render({}, two(), undefined, 0).every((x) => x === 0)).toBe(true);
    expect(render({ screen: 'nope' }, two(), clip(), 0).every((x) => x === 0)).toBe(true);
    expect(render({ screen: '' }, two(), clip(), 0).every((x) => x === 0)).toBe(true);
    expect(render({ video: '' }, two(), clip(), 0).every((x) => x === 0)).toBe(true);
    const nullFrame: VideoFrames = { header: { width: 2, height: 1, fps: 2, frames: 2 }, frame: () => null };
    expect(render({}, two(), nullFrame, 0).every((x) => x === 0)).toBe(true);
    const bad: VideoFrames = { header: { width: 2, height: 1, fps: 2, frames: 2 }, frame: () => { throw new PackError('bad'); } };
    expect(render({}, two(), bad, 0).every((x) => x === 0)).toBe(true);
  });

  it('lights not on the screen are black', () => {
    const l = buildLayout({
      controllers: [{ id: 'c', name: 'C', host: 'x', pixelCount: 2 }],
      runs: [{ id: 'r', controller: 'c', start: 0, count: 1, positions: [[-0.5, 1, 0]] }],
      screens: { s: { name: 'S', shape: 'flat', position: [0, 1, 0], rotation: [0, 0, 0], size: [2, 1], projection: 'straight', lights: { mode: 'covered' } } as ScreenConfig },
    });
    near(render({}, l, clip(), 0), [1, 0, 0, 0, 0, 0]);
  });
});
