import { describe, expect, it, vi } from 'vitest';
import { frameTimes, packSize } from '../src/video/convert.js';
import { ApiError } from '../src/api.js';
import { UploadQueue, type UploadStage } from '../src/video/uploads.js';

const MiB = 1024 * 1024;
const file = (name = 'clip.mp4') => ({ name } as unknown as File);
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeApi(over: Record<string, unknown> = {}) {
  return {
    startVideo: vi.fn(async () => ({ id: 'v1', chunkBytes: 8 * MiB })),
    putVideoChunk: vi.fn(async () => ({ received: 1 })),
    finishVideo: vi.fn(async () => ({}) as never),
    cancelVideo: vi.fn(async () => ({})),
    ...over,
  } as never as ConstructorParameters<typeof UploadQueue>[0]['api'] & Record<string, ReturnType<typeof vi.fn>>;
}
const packOf = (n: number) => async () => new Uint8Array(n);
const settle = async (q: UploadQueue, key: string) => {
  for (let i = 0; i < 50; i++) { await flush(); const s = q.items.find((x) => x.key === key)!.stage; if (s === 'done' || s === 'failed' || s === 'cancelled') return; }
};

describe('packSize', () => {
  it('fits the longest side to 128 or 256', () => {
    expect(packSize(1920, 1080, 'standard')).toEqual({ width: 128, height: 72 });
    expect(packSize(1080, 1920, 'high')).toEqual({ width: 144, height: 256 });
    expect(packSize(1000, 1, 'standard')).toEqual({ width: 128, height: 1 });
  });
});

describe('frameTimes', () => {
  it('has a time per frame, at frame centres, capped', () => {
    expect(frameTimes(1, 30)).toHaveLength(30);
    expect(frameTimes(1, 30)[0]).toBeCloseTo(0.5 / 30);
    expect(frameTimes(700, 30)).toHaveLength(18000);
  });
});

describe('UploadQueue', () => {
  it('goes reading, converting, uploading, done', async () => {
    const api = fakeApi();
    const stages: UploadStage[] = [];
    const progress: number[] = [];
    let q!: UploadQueue;
    q = new UploadQueue({
      convert: async (_f, o) => { await flush(); o.onProgress(0.25); o.onProgress(1); return new Uint8Array(1000); },
      api,
    });
    q.subscribe(() => { const i = q.items[0]; if (i) { if (stages.at(-1) !== i.stage) stages.push(i.stage); if (i.stage === 'converting') progress.push(i.progress); } });
    const key = q.add(file(), 'standard');
    expect(q.items[0]).toMatchObject({ stage: 'reading', name: 'clip' });
    expect(q.busy).toBe(true);
    await settle(q, key);
    expect(stages).toEqual(['reading', 'converting', 'uploading', 'done']);
    expect(progress).toEqual([0.25, 1]);
    expect(q.busy).toBe(false);
  });

  it('sends a 20 MiB pack as 3 chunks', async () => {
    const api = fakeApi();
    const q = new UploadQueue({ convert: packOf(20 * MiB), api });
    const key = q.add(file(), 'high');
    await settle(q, key);
    expect(api.putVideoChunk).toHaveBeenCalledTimes(3);
    expect((api.putVideoChunk as any).mock.calls.map((c: any[]) => c[2].length)).toEqual([8 * MiB, 8 * MiB, 4 * MiB]);
    expect(api.finishVideo).toHaveBeenCalledWith('v1');
  });

  it('fails with the conversion message', async () => {
    const q = new UploadQueue({ convert: async () => { throw new Error('Videos can be up to 10 minutes long.'); }, api: fakeApi() });
    const key = q.add(file(), 'standard');
    await settle(q, key);
    expect(q.items[0]).toMatchObject({ stage: 'failed', error: 'Videos can be up to 10 minutes long.' });
  });

  it('retries a chunk after a network error, waiting 1 s, 3 s and 10 s, then fails and cancels the upload', async () => {
    const put = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const api = fakeApi({ putVideoChunk: put });
    const waits: number[] = [];
    const q = new UploadQueue({ convert: packOf(100), api, sleep: async (ms) => { waits.push(ms); } });
    const key = q.add(file(), 'standard');
    await settle(q, key);
    expect(put).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([1000, 3000, 10000]);
    expect(q.items[0]).toMatchObject({ stage: 'failed', error: 'Failed to fetch' });
    expect(api.cancelVideo).toHaveBeenCalledWith('v1');
  });

  it('a chunk that fails with a server error (5xx) goes through on a later try', async () => {
    let n = 0;
    const put = vi.fn(async () => { if (++n < 3) throw new ApiError(502, 'Bad gateway'); return { received: 1 }; });
    const api = fakeApi({ putVideoChunk: put });
    const waits: number[] = [];
    const q = new UploadQueue({ convert: packOf(100), api, sleep: async (ms) => { waits.push(ms); } });
    const key = q.add(file(), 'standard');
    await settle(q, key);
    expect(put).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 3000]);
    expect(q.items[0]!.stage).toBe('done');
  });

  it('a 4xx is not retried: it fails at once with the server’s message', async () => {
    const put = vi.fn(async () => { throw new ApiError(400, 'no such chunk'); });
    const api = fakeApi({ putVideoChunk: put });
    const sleep = vi.fn(async () => {});
    const q = new UploadQueue({ convert: packOf(100), api, sleep });
    const key = q.add(file(), 'standard');
    await settle(q, key);
    expect(put).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(q.items[0]).toMatchObject({ stage: 'failed', error: 'no such chunk' });
  });

  it('finish is retried after a network error too, but not after a 4xx', async () => {
    let n = 0;
    const finishVideo = vi.fn(async () => { if (++n === 1) throw new TypeError('network'); return {} as never; });
    const q = new UploadQueue({ convert: packOf(100), api: fakeApi({ finishVideo }), sleep: async () => {} });
    const key = q.add(file(), 'standard');
    await settle(q, key);
    expect(finishVideo).toHaveBeenCalledTimes(2);
    expect(q.items[0]!.stage).toBe('done');
    const bad = vi.fn(async () => { throw new ApiError(400, 'that is not a usable video'); });
    const q2 = new UploadQueue({ convert: packOf(100), api: fakeApi({ finishVideo: bad }), sleep: async () => {} });
    const key2 = q2.add(file(), 'standard');
    await settle(q2, key2);
    expect(bad).toHaveBeenCalledTimes(1);
    expect(q2.items[0]).toMatchObject({ stage: 'failed', error: 'that is not a usable video' });
  });

  it('cancel during a wait between tries stops at once', async () => {
    let q!: UploadQueue; let key = '';
    const put = vi.fn(async () => { throw new TypeError('network'); });
    const api = fakeApi({ putVideoChunk: put });
    q = new UploadQueue({ convert: packOf(100), api, sleep: (_ms, signal) => new Promise((_, rej) => {
      signal.addEventListener('abort', () => rej(new DOMException('Cancelled', 'AbortError')));
      q.cancel(key);
    }) });
    key = q.add(file(), 'standard');
    await settle(q, key);
    expect(put).toHaveBeenCalledTimes(1);
    expect(q.items[0]!.stage).toBe('cancelled');
  });

  it('cancel during conversion aborts the signal', async () => {
    let signal!: AbortSignal;
    const convert = (_f: File, o: { signal: AbortSignal }) => new Promise<Uint8Array>((_, rej) => {
      signal = o.signal; o.signal.addEventListener('abort', () => rej(new DOMException('x', 'AbortError')));
    });
    const api = fakeApi();
    const q = new UploadQueue({ convert: convert as never, api });
    const key = q.add(file(), 'standard');
    await flush();
    q.cancel(key);
    await settle(q, key);
    expect(signal.aborted).toBe(true);
    expect(q.items[0]!.stage).toBe('cancelled');
    expect(api.startVideo).not.toHaveBeenCalled();
    expect(q.busy).toBe(false);
  });

  it('cancel during the last chunk is honoured: no finish, upload cancelled', async () => {
    let q!: UploadQueue; let key = '';
    const api = fakeApi({ putVideoChunk: vi.fn(async () => { q.cancel(key); return { received: 1 }; }) });
    q = new UploadQueue({ convert: packOf(100), api });
    key = q.add(file(), 'standard');
    await settle(q, key);
    expect(q.items[0]!.stage).toBe('cancelled');
    expect(api.finishVideo).not.toHaveBeenCalled();
    expect(api.cancelVideo).toHaveBeenCalledWith('v1');
  });

  it('dismiss removes finished items only', async () => {
    const q = new UploadQueue({ convert: packOf(10), api: fakeApi() });
    const key = q.add(file(), 'standard');
    q.dismiss(key);
    expect(q.items).toHaveLength(1);
    await settle(q, key);
    q.dismiss(key);
    expect(q.items).toHaveLength(0);
  });
});
