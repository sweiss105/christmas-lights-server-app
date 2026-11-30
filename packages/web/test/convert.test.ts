import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertVideo } from '../src/video/convert.js';

/**
 * A stand-in for the browser bits convertVideo uses: a <video> that loads and seeks at once and
 * presents each frame (requestVideoFrameCallback), and a canvas that makes tiny "JPEGs".
 */
class FakeVideo extends EventTarget {
  muted = false; playsInline = false; preload = ''; style = { cssText: '' };
  videoWidth = 320; videoHeight = 180; duration = 0.1;
  private t = 0;
  set src(_u: string) { setTimeout(() => this.dispatchEvent(new Event('loadeddata')), 0); }
  get currentTime() { return this.t; }
  set currentTime(v: number) { this.t = v; setTimeout(() => this.dispatchEvent(new Event('seeked')), 0); }
  requestVideoFrameCallback(cb: () => void) { setTimeout(cb, 0); return 1; }
  removeAttribute() {}
  load() {}
  remove() {}
}

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };
let savedAny: typeof AbortSignal.any;

beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  savedAny = AbortSignal.any;
  vi.stubGlobal('document', {
    createElement: (tag: string) => tag === 'video' ? new FakeVideo() : {
      width: 0, height: 0,
      getContext: () => ({ drawImage() {} }),
      toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array([1, 2, 3])])),
    },
    body: { appendChild() {} },
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  (AbortSignal as { any?: unknown }).any = savedAny;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('convertVideo', () => {
  it('converts on a browser without AbortSignal.any (Safari < 17.4, Firefox < 124)', async () => {
    delete (AbortSignal as { any?: unknown }).any;
    const progress: number[] = [];
    const pack = await convertVideo({} as File, { quality: 'standard', signal: new AbortController().signal, onProgress: (f) => progress.push(f) });
    expect(pack.length).toBeGreaterThan(0);
    expect(progress).toEqual([1 / 3, 2 / 3, 1]);
    await new Promise((r) => setTimeout(r, 10));
    expect(unhandled).toEqual([]);
  });

  it('Cancel part-way rejects with AbortError and leaves no unhandled rejection', async () => {
    const ctl = new AbortController();
    const done = convertVideo({} as File, { quality: 'standard', signal: ctl.signal, onProgress: () => ctl.abort() });
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((r) => setTimeout(r, 10));
    expect(unhandled).toEqual([]);
  });
});
