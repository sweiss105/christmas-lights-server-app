import { randomUUID } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PackedVideo, PackError, type ByteSource, type MediaLibrary } from '@xmas/engine';
import type { ShowState, VideoInfo } from './store.js';

export const CHUNK_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 400 * 1024 * 1024;
const STALE_UPLOAD_MS = 60 * 60 * 1000;
const MAX_NAME = 80;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isVideoId = (id: string) => ID.test(id);
/** The only file a video is ever read from or deleted as: its name comes from the id, never from stored data. */
const packFile = (id: string) => `video-${id}.xvf`;
/** Keep only the entries of a posted `videos` map that are well formed (key is an id, id matches, file is its own). */
export function validVideos(v: unknown): Record<string, VideoInfo> {
  const out: Record<string, VideoInfo> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [key, e] of Object.entries(v as Record<string, VideoInfo>)) {
    if (ID.test(key) && e && typeof e === 'object' && e.id === key && e.file === packFile(key)) out[key] = e;
  }
  return out;
}

class HttpError extends Error { constructor(public statusCode: number, message: string) { super(message); } }

interface UploadMeta { name: string; quality: 'standard' | 'high'; bytes: number }

/** A file read with positional reads. Reading after close() throws (never returns stale bytes). */
class FileSource implements ByteSource {
  readonly size: number;
  private fd: number | null;
  constructor(path: string) {
    this.fd = openSync(path, 'r');
    try { this.size = fstatSync(this.fd).size; } catch (e) { closeSync(this.fd); throw e; }
  }
  read(offset: number, length: number): Uint8Array {
    if (this.fd === null) throw new Error('video file is closed');
    const buf = Buffer.alloc(Math.max(0, Math.min(length, this.size - offset)));
    let got = 0;
    while (got < buf.length) {
      const n = readSync(this.fd, buf, got, buf.length - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    return got === buf.length ? buf : buf.subarray(0, got);
  }
  close() { if (this.fd !== null) { try { closeSync(this.fd); } catch { /* already gone */ } this.fd = null; } }
}

export function registerVideos(
  server: FastifyInstance,
  deps: { state: ShowState; dataDir: string; persist(): Promise<void>; sceneUses(id: string): string[] },
): { media: MediaLibrary; sweep(): Promise<void> } {
  const { state, persist, sceneUses } = deps;
  const dir = join(deps.dataDir, 'videos');
  const uploadDir = (id: string) => join(dir, `upload-${id}`);
  const list = () => state.videos ?? {};

  // ---- media: one open file and PackedVideo per listed video -------------------------
  // `info` is the entry the cache was made for; a different entry object (finish, restore) means start over.
  // A miss (file missing or unreadable) is remembered too, so the disk is not touched on every frame.
  const cache = new Map<string, { info: VideoInfo; src: FileSource | null; video: PackedVideo | null }>();
  const forget = (id: string) => { cache.get(id)?.src?.close(); cache.delete(id); };
  const media: MediaLibrary = {
    video(id) {
      const info = ID.test(id) ? list()[id] : undefined;
      if (!info) { if (cache.has(id)) forget(id); return undefined; }
      let hit = cache.get(id);
      if (hit && hit.info !== info) { forget(id); hit = undefined; }
      if (!hit) {
        let src: FileSource | null = null;
        let video: PackedVideo | null = null;
        try { src = new FileSource(join(dir, packFile(id))); video = new PackedVideo(src); } catch (e) {
          src?.close(); src = null;
          if (!(e instanceof PackError) && (e as NodeJS.ErrnoException).code !== 'ENOENT') server.log.warn(e);
        }
        hit = { info, src, video };
        cache.set(id, hit);
      }
      return hit.video ?? undefined;
    },
  };

  // ---- helpers ------------------------------------------------------------------
  const videoId = (id: string) => { if (!ID.test(id)) throw new HttpError(404, 'no such video'); return id; };
  const entry = (id: string) => {
    const v = list()[videoId(id)];
    if (!v) throw new HttpError(404, 'no such video');
    return v;
  };
  const readMeta = async (id: string): Promise<UploadMeta> => {
    try { return JSON.parse(await readFile(join(uploadDir(videoId(id)), 'meta.json'), 'utf8')) as UploadMeta; } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(404, 'no such upload');
    }
  };
  const chunkCount = (bytes: number) => Math.max(1, Math.ceil(bytes / CHUNK_BYTES));
  const cleanName = (v: unknown) => {
    if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, 'name must be text');
    return v.trim().slice(0, MAX_NAME);
  };

  // ---- routes -------------------------------------------------------------------
  /** The videos, each with `missing` when its file isn't there (a backup restored on a new server has none). */
  server.get('/api/videos', async () => {
    const has = async (id: string) => { try { return (await stat(join(dir, packFile(id)))).isFile(); } catch { return false; } };
    const sorted = Object.values(list()).sort((a, b) => a.name.localeCompare(b.name));
    return Promise.all(sorted.map(async (v) => ({ ...v, missing: !(await has(v.id)) })));
  });

  server.post<{ Body: { name?: unknown; quality?: unknown; bytes?: unknown } }>('/api/videos', async (req) => {
    const b = req.body ?? {};
    const name = cleanName(b.name);
    if (b.quality !== 'standard' && b.quality !== 'high') throw new HttpError(400, 'quality must be "standard" or "high"');
    if (typeof b.bytes !== 'number' || !Number.isInteger(b.bytes) || b.bytes <= 0) throw new HttpError(400, 'bytes must be the size of the file');
    if (b.bytes > MAX_VIDEO_BYTES) throw new HttpError(400, 'that video is too big (400 MB at most)');
    const id = randomUUID();
    await mkdir(uploadDir(id), { recursive: true });
    const meta: UploadMeta = { name, quality: b.quality, bytes: b.bytes };
    await writeFile(join(uploadDir(id), 'meta.json'), JSON.stringify(meta));
    return { id, chunkBytes: CHUNK_BYTES };
  });

  // The route's own bodyLimit caps a chunk at 8 MiB (the octet-stream parser's larger limit is for house scans).
  server.put<{ Params: { id: string; n: string }; Body: Buffer }>('/api/videos/:id/chunks/:n', { bodyLimit: CHUNK_BYTES }, async (req) => {
    const meta = await readMeta(req.params.id);
    const n = Number(req.params.n);
    if (!/^\d+$/.test(req.params.n) || n >= chunkCount(meta.bytes)) throw new HttpError(400, 'no such chunk');
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'send the chunk as application/octet-stream');
    const folder = uploadDir(req.params.id);
    await writeFile(join(folder, `${n}.tmp`), req.body);
    await rename(join(folder, `${n}.tmp`), join(folder, String(n)));
    const now = new Date();
    await utimes(folder, now, now).catch(() => {});
    return { received: req.body.length };
  });

  server.post<{ Params: { id: string } }>('/api/videos/:id/finish', async (req) => {
    const id = videoId(req.params.id);
    const meta = await readMeta(id);
    const folder = uploadDir(id);
    const file = packFile(id);
    const fail = async (message: string): Promise<never> => {
      await rm(folder, { recursive: true, force: true });
      await rm(join(dir, `${file}.tmp`), { force: true });
      throw new HttpError(400, message);
    };
    const tmp = join(dir, `${file}.tmp`);
    let total = 0;
    const out = await open(tmp, 'w');
    try {
      for (let n = 0; n < chunkCount(meta.bytes); n++) {
        let part: Buffer;
        try { part = await readFile(join(folder, String(n))); } catch { await out.close(); return await fail('the upload is missing a piece; please try again'); }
        total += part.length;
        await out.write(part);
      }
    } finally { await out.close().catch(() => {}); }
    if (total !== meta.bytes) return fail('the video did not arrive whole; please try again');
    let header;
    try {
      const src = new FileSource(tmp);
      try { header = new PackedVideo(src).header; } finally { src.close(); } // reads and checks the index
    } catch (e) {
      return fail(e instanceof PackError ? `that is not a usable video (${e.message})` : 'that video could not be read');
    }
    await rename(tmp, join(dir, file));
    await rm(folder, { recursive: true, force: true });
    const info: VideoInfo = {
      id, name: meta.name, file, bytes: total, width: header.width, height: header.height, fps: header.fps,
      frames: header.frames, quality: meta.quality, uploadedAt: new Date().toISOString(),
    };
    state.videos = { ...list(), [id]: info };
    await persist();
    return info;
  });

  server.delete<{ Params: { id: string } }>('/api/videos/:id/upload', async (req) => {
    await rm(uploadDir(videoId(req.params.id)), { recursive: true, force: true });
    return { cancelled: req.params.id };
  });

  server.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/videos/:id', async (req) => {
    const v = entry(req.params.id);
    v.name = cleanName(req.body?.name); // in place, so the open file stays cached
    await persist();
    return v;
  });

  server.delete<{ Params: { id: string }; Querystring: { confirm?: string } }>('/api/videos/:id', async (req, reply) => {
    const v = entry(req.params.id);
    const scenes = sceneUses(v.id);
    if (scenes.length && req.query.confirm !== '1') {
      return reply.code(409).send({ error: `${scenes.length === 1 ? 'A scene uses' : 'Scenes use'} this video`, scenes });
    }
    const { [v.id]: _gone, ...rest } = list();
    state.videos = rest;
    forget(v.id); // an effect still holding it now fails its reads and renders black
    await rm(join(dir, packFile(v.id)), { force: true });
    await persist();
    return { deleted: v.id };
  });

  server.get<{ Params: { id: string }; Querystring: { v?: string } }>('/api/videos/:id/pack', async (req, reply) => {
    const v = entry(req.params.id);
    const path = join(dir, packFile(v.id));
    let bytes: number;
    try { bytes = (await stat(path)).size; } catch { throw new HttpError(404, 'video file is missing'); }
    reply.header('content-type', 'application/octet-stream').header('content-length', bytes)
      .header('cache-control', req.query.v ? 'private, max-age=31536000, immutable' : 'no-cache');
    return reply.send(createReadStream(path));
  });

  // ---- housekeeping --------------------------------------------------------------
  /** Remove upload folders nobody has touched for an hour, and files of cached videos that were dropped. */
  const sweep = async () => {
    for (const id of [...cache.keys()]) if (!list()[id]) forget(id);
    let names: string[];
    try { names = await readdir(dir); } catch { return; }
    for (const name of names) {
      if (!name.startsWith('upload-')) continue;
      try {
        const st = await stat(join(dir, name));
        if (Date.now() - st.mtimeMs > STALE_UPLOAD_MS) await rm(join(dir, name), { recursive: true, force: true });
      } catch { /* gone already */ }
    }
  };

  server.addHook('onClose', async () => { for (const id of [...cache.keys()]) forget(id); });
  return { media, sweep };
}
