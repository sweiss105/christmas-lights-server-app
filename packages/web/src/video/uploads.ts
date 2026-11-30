import { api, ApiError } from '../api';
import { convertVideo } from './convert';

export type UploadStage = 'reading' | 'converting' | 'uploading' | 'done' | 'failed' | 'cancelled';
export interface UploadItem { key: string; name: string; stage: UploadStage; progress: number; error?: string }

interface Deps {
  convert: typeof convertVideo;
  api: Pick<typeof api, 'startVideo' | 'putVideoChunk' | 'finishVideo' | 'cancelVideo'>;
  /** Wait `ms`, rejecting with an AbortError on Cancel (injected for tests). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Waits before each retry of a chunk or the finish: a brief network drop shouldn't lose a long conversion. */
const RETRY_WAITS_MS = [1000, 3000, 10_000];
const cancelled = () => new DOMException('Cancelled', 'AbortError');
/** Worth trying again: the network failed (no response) or the server had a problem (5xx). A 4xx won't change. */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(cancelled()); return; }
  const onAbort = () => { clearTimeout(timer); reject(cancelled()); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

/** Videos being converted and uploaded, one after another; the tray shows `items`. */
export class UploadQueue {
  private list: UploadItem[] = [];
  private listeners = new Set<() => void>();
  private controllers = new Map<string, AbortController>();
  private pending: (() => Promise<void>)[] = [];
  private running = false;
  private n = 0;
  private snapshot: UploadItem[] = [];

  constructor(private deps: Deps) {}

  get items(): UploadItem[] { return this.snapshot; }
  get busy(): boolean { return this.list.some((i) => i.stage === 'reading' || i.stage === 'converting' || i.stage === 'uploading'); }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  add(file: File, quality: 'standard' | 'high'): string {
    const key = `up${++this.n}`;
    const ctl = new AbortController();
    this.controllers.set(key, ctl);
    this.list.push({ key, name: file.name.replace(/\.[^.]+$/, '') || file.name, stage: 'reading', progress: 0 });
    this.emit();
    this.pending.push(() => this.run(key, file, quality, ctl.signal));
    void this.pump();
    return key;
  }

  cancel(key: string): void { this.controllers.get(key)?.abort(); }

  dismiss(key: string): void {
    const it = this.list.find((i) => i.key === key);
    if (!it || it.stage === 'reading' || it.stage === 'converting' || it.stage === 'uploading') return;
    this.list = this.list.filter((i) => i.key !== key);
    this.emit();
  }

  private emit() {
    this.snapshot = this.list.map((i) => ({ ...i }));
    for (const fn of [...this.listeners]) fn();
  }

  private set(key: string, patch: Partial<UploadItem>) {
    const it = this.list.find((i) => i.key === key);
    if (!it) return;
    Object.assign(it, patch);
    this.emit();
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    while (this.pending.length) await this.pending.shift()!();
    this.running = false;
  }

  private async run(key: string, file: File, quality: 'standard' | 'high', signal: AbortSignal) {
    let videoId: string | undefined;
    try {
      if (signal.aborted) throw cancelled();
      this.set(key, { stage: 'reading', progress: 0 });
      const pack = await this.deps.convert(file, {
        quality, signal,
        onProgress: (f) => this.set(key, { stage: 'converting', progress: f }),
      });
      if (signal.aborted) throw cancelled();
      this.set(key, { stage: 'uploading', progress: 0 });
      const name = this.list.find((i) => i.key === key)!.name;
      const start = await this.deps.api.startVideo(name, quality, pack.length);
      videoId = start.id;
      const count = Math.max(1, Math.ceil(pack.length / start.chunkBytes));
      for (let c = 0; c < count; c++) {
        const chunk = pack.subarray(c * start.chunkBytes, Math.min(pack.length, (c + 1) * start.chunkBytes));
        await this.withRetries(() => this.deps.api.putVideoChunk(start.id, c, chunk), signal);
        this.set(key, { progress: (c + 1) / count });
      }
      if (signal.aborted) throw cancelled();
      await this.withRetries(() => this.deps.api.finishVideo(start.id), signal);
      this.set(key, { stage: 'done', progress: 1 });
    } catch (e) {
      const cancelled = signal.aborted;
      if (videoId) await this.deps.api.cancelVideo(videoId).catch(() => {});
      this.set(key, cancelled ? { stage: 'cancelled' } : { stage: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.controllers.delete(key);
    }
  }

  /** Run `fn`, trying again after a network error or a 5xx (waiting longer each time); a 4xx fails at once. */
  private async withRetries(fn: () => Promise<unknown>, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw cancelled();
      try { await fn(); return; } catch (e) {
        if (!retryable(e) || attempt >= RETRY_WAITS_MS.length) throw e;
      }
      await (this.deps.sleep ?? sleep)(RETRY_WAITS_MS[attempt]!, signal);
    }
  }
}

export const uploads = new UploadQueue({ convert: convertVideo, api });
