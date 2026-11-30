import { existsSync } from 'node:fs';
import { mkdtemp, readdir, utimes, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPack, PackError } from '@xmas/engine';
import { createApp, type App } from '../src/api.js';
import type { ShowState, VideoInfo } from '../src/store.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const solid = (w: number, h: number, r: number, g: number, b: number) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([r, g, b, 255], i * 4);
  return new Uint8Array(jpeg.encode({ data, width: w, height: h }, 90).data);
};
const pack = () => Buffer.from(buildPack({ width: 4, height: 2, fps: 30, frames: 2 }, [solid(4, 2, 255, 0, 0), solid(4, 2, 0, 0, 255)]));

async function makeApp(scenes: ShowState['scenes'] = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'xmas-videos-'));
  const state: ShowState = {
    layout: {
      controllers: [{ id: 'a', name: 'A', host: '127.0.0.1', port: 9, pixelCount: 10 }],
      runs: [{ id: 'r', controller: 'a', start: 0, count: 10, points: [[0, 0, 0], [1, 0, 0]] }],
    },
    scenes,
    activeScene: null,
    output: { brightness: 1, gamma: 1, fps: 40, enabled: false, transition: 0 },
  };
  const app: App = await createApp({ state, statePath: join(dir, 'state.json'), now: () => Date.parse('2026-12-21T20:00:00Z') });
  cleanups.push(() => app.server.close(), () => rm(dir, { recursive: true, force: true }));
  return { app, state, dir, videos: join(dir, 'videos') };
}

const put = (app: App, id: string, n: number, body: Buffer) =>
  app.server.inject({ method: 'PUT', url: `/api/videos/${id}/chunks/${n}`, headers: { 'content-type': 'application/octet-stream' }, payload: body });
const create = async (app: App, bytes: number, name = 'Clip') => (await app.server.inject({ method: 'POST', url: '/api/videos', payload: { name, quality: 'standard', bytes } })).json() as { id: string; chunkBytes: number };

/** Create and send a whole (single-chunk) pack; returns the upload id. */
async function upload(app: App, p: Buffer, name = 'Clip') {
  const { id } = await create(app, p.length, name);
  expect((await put(app, id, 0, p)).statusCode).toBe(200);
  return id;
}
const finish = (app: App, id: string) => app.server.inject({ method: 'POST', url: `/api/videos/${id}/finish` });
const mediaOf = (app: App) => (app.engine() as unknown as { media: { video(id: string): { frame(i: number): unknown } | undefined } }).media;

/** A pack of noisy 256x256 frames, bigger than one 8 MiB chunk. */
function bigPack() {
  const frames: Uint8Array[] = [];
  for (let f = 0; f < 90; f++) {
    const data = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256);
    frames.push(new Uint8Array(jpeg.encode({ data, width: 256, height: 256 }, 95).data));
  }
  return Buffer.from(buildPack({ width: 256, height: 256, fps: 30, frames: frames.length }, frames));
}

describe('video storage and upload', () => {
  it('creates, takes chunks, finishes, lists and serves the pack byte-identical', async () => {
    const { app } = await makeApp();
    const p = pack();
    const made = await create(app, p.length);
    expect(made.chunkBytes).toBe(8388608);
    expect((await put(app, made.id, 0, p)).json()).toEqual({ received: p.length });
    const fin = await app.server.inject({ method: 'POST', url: `/api/videos/${made.id}/finish` });
    expect(fin.statusCode).toBe(200);
    expect(fin.json()).toMatchObject({ id: made.id, name: 'Clip', frames: 2, width: 4, height: 2, fps: 30, bytes: p.length, quality: 'standard' });
    const listed = (await app.server.inject('/api/videos')).json();
    expect(listed).toHaveLength(1);
    const got = await app.server.inject(`/api/videos/${made.id}/pack?v=1`);
    expect(Buffer.compare(got.rawPayload, p)).toBe(0);
    expect(got.headers['cache-control']).toContain('immutable');
  });

  it('assembles two chunks in order', async () => {
    const { app, videos } = await makeApp();
    const p = bigPack();
    expect(p.length).toBeGreaterThan(8 * 1024 * 1024); expect(p.length).toBeLessThanOrEqual(16 * 1024 * 1024);
    const { id, chunkBytes } = await create(app, p.length);
    expect((await put(app, id, 2, Buffer.alloc(1))).statusCode).toBe(400); // only chunks 0 and 1 exist
    expect((await put(app, id, 1, p.subarray(chunkBytes))).statusCode).toBe(200);
    expect((await finish(app, id)).statusCode).toBe(400); // chunk 0 still missing
    const again = await create(app, p.length);
    await put(app, again.id, 1, p.subarray(chunkBytes));
    await put(app, again.id, 0, p.subarray(0, chunkBytes));
    const fin = await finish(app, again.id);
    expect(fin.statusCode).toBe(200);
    expect(fin.json().frames).toBe(90);
    expect(Buffer.compare((await app.server.inject(`/api/videos/${again.id}/pack`)).rawPayload, p)).toBe(0);
    expect((await readdir(videos)).filter((n) => n.startsWith('upload-'))).toEqual([]); // the failed finish cleaned up
  });

  it('refuses a finished upload that is not a pack, and cleans up', async () => {
    const { app, videos } = await makeApp();
    const p = pack();
    const bad = Buffer.from(p); bad[0] = 0x59;
    const { id } = await create(app, bad.length);
    await put(app, id, 0, bad);
    const fin = await app.server.inject({ method: 'POST', url: `/api/videos/${id}/finish` });
    expect(fin.statusCode).toBe(400);
    expect((await app.server.inject('/api/videos')).json()).toEqual([]);
    expect(await readdir(videos)).toEqual([]);
  });

  it('refuses a finished upload of the wrong size', async () => {
    const { app, videos } = await makeApp();
    const p = pack();
    const { id } = await create(app, p.length + 5);
    await put(app, id, 0, p);
    expect((await app.server.inject({ method: 'POST', url: `/api/videos/${id}/finish` })).statusCode).toBe(400);
    expect(await readdir(videos)).toEqual([]);
  });

  it('cancel removes the upload folder', async () => {
    const { app, videos } = await makeApp();
    const { id } = await create(app, 100);
    await put(app, id, 0, Buffer.alloc(100));
    expect(existsSync(join(videos, `upload-${id}`))).toBe(true);
    expect((await app.server.inject({ method: 'DELETE', url: `/api/videos/${id}/upload` })).statusCode).toBe(200);
    expect(existsSync(join(videos, `upload-${id}`))).toBe(false);
  });

  it('sweep removes upload folders older than an hour and keeps fresh ones', async () => {
    const { app, videos } = await makeApp();
    const old = await create(app, 100);
    const fresh = await create(app, 100);
    const t = new Date(Date.now() - 2 * 3600_000);
    await utimes(join(videos, `upload-${old.id}`), t, t);
    await app.sweepVideos();
    expect(existsSync(join(videos, `upload-${old.id}`))).toBe(false);
    expect(existsSync(join(videos, `upload-${fresh.id}`))).toBe(true);
  });

  it('rejects an oversized video and a chunk over 8 MiB, but still takes a house scan', async () => {
    const { app } = await makeApp();
    expect((await app.server.inject({ method: 'POST', url: '/api/videos', payload: { name: 'X', quality: 'standard', bytes: 400 * 1024 * 1024 + 1 } })).statusCode).toBe(400);
    const { id } = await create(app, 20 * 1024 * 1024);
    expect((await put(app, id, 0, Buffer.alloc(8 * 1024 * 1024 + 1))).statusCode).toBe(413);
    expect((await put(app, id, 0, Buffer.alloc(8 * 1024 * 1024))).statusCode).toBe(200);
    const glb = Buffer.alloc(9 * 1024 * 1024); glb.write('glTF', 0, 'ascii'); glb.writeUInt32LE(2, 4);
    const house = await app.server.inject({ method: 'POST', url: '/api/house/parts', headers: { 'content-type': 'model/gltf-binary' }, payload: glb });
    expect(house.statusCode).toBe(200);
    const house2 = await app.server.inject({ method: 'POST', url: '/api/house/parts', headers: { 'content-type': 'application/octet-stream' }, payload: glb });
    expect(house2.statusCode).toBe(200);
  });

  it('chunks do not count as changes, finish does', async () => {
    const { app } = await makeApp();
    const rev = async () => (await app.server.inject('/api/status')).json().rev.n as number;
    const p = pack();
    const before = await rev();
    const { id } = await create(app, p.length);
    const afterCreate = await rev();
    await put(app, id, 0, p);
    expect(await rev()).toBe(afterCreate);
    await finish(app, id);
    expect(await rev()).toBe(afterCreate + 1);
    expect(afterCreate).toBeGreaterThan(before);
  });

  it('deleting a video in use asks first; confirm deletes it and the scene renders black', async () => {
    const scene = { name: 'Movie', layers: [{ id: 'l', effect: 'video', params: { video: '' } }] };
    const { app, state } = await makeApp({ Movie: scene });
    const id = await upload(app, pack());
    await finish(app, id);
    (scene.layers[0]!.params as Record<string, unknown>).video = id;
    const refused = await app.server.inject({ method: 'DELETE', url: `/api/videos/${id}` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().scenes).toEqual(['Movie']);
    expect(Object.keys(state.videos!)).toEqual([id]);
    const ok = await app.server.inject({ method: 'DELETE', url: `/api/videos/${id}?confirm=1` });
    expect(ok.statusCode).toBe(200);
    expect((await app.server.inject('/api/videos')).json()).toEqual([]);
    expect((await app.server.inject({ method: 'POST', url: '/api/scenes/Movie/activate' })).statusCode).toBe(200);
    expect([...(await app.server.inject('/api/frame')).rawPayload.subarray(0, 3)]).toEqual([0, 0, 0]);
  });

  it('a listed video whose file is missing is undefined, and /api/frame still answers', async () => {
    const { app, state, videos } = await makeApp({ Movie: { name: 'Movie', layers: [{ id: 'l', effect: 'video', params: { video: '11111111-2222-4333-8444-555555555555' } }] } });
    await mkdir(videos, { recursive: true });
    state.videos = { '11111111-2222-4333-8444-555555555555': { id: '11111111-2222-4333-8444-555555555555', name: 'X', file: 'video-11111111-2222-4333-8444-555555555555.xvf', bytes: 1, width: 4, height: 2, fps: 30, frames: 2, quality: 'standard', uploadedAt: '' } };
    expect(mediaOf(app).video('11111111-2222-4333-8444-555555555555')).toBeUndefined();
    expect(mediaOf(app).video('not-listed')).toBeUndefined();
    await app.server.inject({ method: 'POST', url: '/api/scenes/Movie/activate' });
    expect((await app.server.inject('/api/frame')).statusCode).toBe(200);
  });

  it('the list says which videos have no file (e.g. after restoring a backup on a new server)', async () => {
    const { app, state } = await makeApp();
    const id = await upload(app, pack());
    expect((await finish(app, id)).statusCode).toBe(200);
    const ghost = '11111111-2222-4333-8444-555555555555';
    state.videos = { ...state.videos, [ghost]: { id: ghost, name: 'Gone', file: `video-${ghost}.xvf`, bytes: 1, width: 4, height: 2, fps: 30, frames: 2, quality: 'standard', uploadedAt: '' } };
    const listed = (await app.server.inject('/api/videos')).json() as (VideoInfo & { missing: boolean })[];
    expect(listed.map((v) => [v.name, v.missing])).toEqual([['Clip', false], ['Gone', true]]);
    expect(state.videos[ghost]).not.toHaveProperty('missing'); // not stored
  });

  it('finding a video: a miss is remembered until the entry changes', async () => {
    const { app, state, videos } = await makeApp();
    const p = pack();
    await mkdir(videos, { recursive: true });
    const entry = (): VideoInfo => ({ id: '11111111-2222-4333-8444-555555555555', name: 'X', file: 'video-11111111-2222-4333-8444-555555555555.xvf', bytes: p.length, width: 4, height: 2, fps: 30, frames: 2, quality: 'standard', uploadedAt: '' });
    state.videos = { '11111111-2222-4333-8444-555555555555': entry() };
    expect(mediaOf(app).video('11111111-2222-4333-8444-555555555555')).toBeUndefined();
    await writeFile(join(videos, 'video-11111111-2222-4333-8444-555555555555.xvf'), p); // file appears, entry unchanged: still the remembered miss
    expect(mediaOf(app).video('11111111-2222-4333-8444-555555555555')).toBeUndefined();
    state.videos = { '11111111-2222-4333-8444-555555555555': entry() }; // a new entry (finish or restore) is looked at again
    expect(mediaOf(app).video('11111111-2222-4333-8444-555555555555')).toBeDefined();
  });

  it('a copy held by an effect fails its reads once the video is deleted', async () => {
    const { app } = await makeApp();
    const id = await upload(app, pack());
    await finish(app, id);
    const held = mediaOf(app).video(id)!;
    expect(held.frame(0)).toBeTruthy();
    expect((await app.server.inject({ method: 'DELETE', url: `/api/videos/${id}` })).statusCode).toBe(200);
    expect(() => held.frame(1)).toThrow(PackError); // frame 1 was never decoded, so it needs the closed file
    expect(mediaOf(app).video(id)).toBeUndefined();
  });

  it('renames', async () => {
    const { app } = await makeApp();
    const id = await upload(app, pack(), 'B');
    await finish(app, id);
    expect((await app.server.inject({ method: 'PATCH', url: `/api/videos/${id}`, payload: { name: ' New ' } })).json().name).toBe('New');
  });

  it('a restore with a hostile file name never reaches outside the videos folder', async () => {
    const { app, state, dir } = await makeApp();
    const id = '99999999-2222-4333-8444-555555555555';
    const outside = join(dir, 'secret.txt');
    await writeFile(outside, 'keep me');
    const hostile = { id, name: 'Bad', file: '../secret.txt', bytes: 7, width: 4, height: 2, fps: 30, frames: 2, quality: 'standard', uploadedAt: '' };
    const good = { ...hostile, id: '88888888-2222-4333-8444-555555555555', name: 'Good', file: 'video-88888888-2222-4333-8444-555555555555.xvf' };
    const res = await app.server.inject({ method: 'POST', url: '/api/restore', payload: { ...state, videos: { [id]: hostile, [good.id]: good, notanid: { ...hostile, id: 'notanid' } } } });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(state.videos!)).toEqual([good.id]); // only the well-formed entry is kept
    // even if one slipped in, nothing is derived from `file`
    state.videos = { [id]: hostile };
    expect((await app.server.inject(`/api/videos/${id}/pack`)).statusCode).toBe(404);
    expect(mediaOf(app).video(id)).toBeUndefined();
    expect((await app.server.inject({ method: 'DELETE', url: `/api/videos/${id}` })).statusCode).toBe(200);
    expect(await readFile(outside, 'utf8')).toBe('keep me');
  });
});
