import { PACK_LIMITS, buildPack } from '@xmas/engine';

const MAX_SECONDS = 600;

/** The size frames are stored at: longest side 128 (standard) or 256 (high), same shape as the video. */
export function packSize(videoW: number, videoH: number, quality: 'standard' | 'high'): { width: number; height: number } {
  const side = quality === 'high' ? 256 : 128;
  const k = side / Math.max(videoW, videoH, 1);
  return { width: Math.max(1, Math.round(videoW * k)), height: Math.max(1, Math.round(videoH * k)) };
}

/** Middle-of-frame times for a clip of `durationS` seconds at `fps`, at most PACK_LIMITS.maxFrames. */
export function frameTimes(durationS: number, fps: number): number[] {
  const n = Math.min(PACK_LIMITS.maxFrames, Math.max(0, Math.floor(durationS * fps)));
  return Array.from({ length: n }, (_, i) => i / fps + 0.5 / fps);
}

const FAIL_LOAD = "This browser can't play this video file. Try saving it as MP4 (H.264).";
const FAIL_STALLED = 'The video stopped converting part-way. Try again, or save it as MP4 (H.264) first.';
const LOAD_TIMEOUT_MS = 15_000;
const SEEK_TIMEOUT_MS = 10_000;
const FRAME_WAIT_MS = 300;
const aborted = () => new DOMException('Cancelled', 'AbortError');

/** Wait for the `ok` event on the element, failing on error, timeout or Cancel. */
function wait(el: HTMLVideoElement, ok: string, signal: AbortSignal, timeoutMs: number, timeoutMsg: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish = (fn: () => void) => { clearTimeout(timer); el.removeEventListener(ok, onOk); el.removeEventListener('error', onErr); signal.removeEventListener('abort', onAbort); fn(); };
    const onOk = () => finish(resolve);
    const onErr = () => finish(() => reject(new Error(timeoutMsg)));
    const onAbort = () => finish(() => reject(aborted()));
    const timer = setTimeout(() => finish(() => reject(new Error(timeoutMsg))), timeoutMs);
    if (signal.aborted) { onAbort(); return; }
    el.addEventListener(ok, onOk);
    el.addEventListener('error', onErr);
    signal.addEventListener('abort', onAbort);
  });
}

/**
 * After a seek, give Safari a moment to paint the sought frame. Resolves true when a frame was
 * presented, false when none came in time (carry on); rejects when any of `signals` aborts. (Not
 * AbortSignal.any: older Safari, Firefox and Chrome don't have it.)
 */
function nextFrame(el: HTMLVideoElement, signals: AbortSignal[]): Promise<boolean> {
  const rvfc = (el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
  if (!rvfc) return Promise.resolve(false);
  return new Promise<boolean>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const s of signals) s.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(aborted()));
    const timer = setTimeout(() => finish(() => resolve(false)), FRAME_WAIT_MS);
    if (signals.some((s) => s.aborted)) { onAbort(); return; }
    for (const s of signals) s.addEventListener('abort', onAbort);
    rvfc.call(el, () => finish(() => resolve(true)));
  });
}

/** Play a video file frame by frame in the browser and pack it as small JPEGs (a video pack). */
export async function convertVideo(file: File, o: { quality: 'standard' | 'high'; signal: AbortSignal; onProgress(f: number): void }): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  // In the page (but invisible): Safari may not load or paint a video that is not.
  video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(video);
  try {
    const loaded = wait(video, 'loadeddata', o.signal, LOAD_TIMEOUT_MS, FAIL_LOAD);
    loaded.catch(() => {}); // awaited below; this only stops an unhandled rejection if setting src throws
    video.src = url;
    await loaded;
    const { videoWidth, videoHeight, duration } = video;
    if (!videoWidth || !videoHeight || !Number.isFinite(duration) || duration <= 0) throw new Error(FAIL_LOAD);
    if (duration > MAX_SECONDS) throw new Error('Videos can be up to 10 minutes long.');
    const size = packSize(videoWidth, videoHeight, o.quality);
    const canvas = document.createElement('canvas');
    canvas.width = size.width; canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("This browser can't convert videos.");
    const times = frameTimes(duration, PACK_LIMITS.fps);
    const jpegs: Uint8Array[] = [];
    let useFrameWait = true;
    for (let i = 0; i < times.length; i++) {
      if (o.signal.aborted) throw aborted();
      const seeked = wait(video, 'seeked', o.signal, SEEK_TIMEOUT_MS, FAIL_STALLED);
      seeked.catch(() => {}); // awaited below; this only stops an unhandled rejection if anything before that throws
      const frameStop = new AbortController();
      try {
        video.currentTime = Math.min(times[i]!, Math.max(0, duration - 0.001));
        // Registered right after the seek starts: the frame may be presented before `seeked` is dispatched.
        const frame = useFrameWait ? nextFrame(video, [o.signal, frameStop.signal]) : Promise.resolve(true);
        frame.catch(() => {}); // if `seeked` fails first
        await seeked;
        if (!(await frame)) useFrameWait = false; // never presented (hidden, background tab): stop waiting for every frame
      } finally { frameStop.abort(); }
      ctx.drawImage(video, 0, 0, size.width, size.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) throw new Error("This browser couldn't make a picture from the video.");
      jpegs.push(new Uint8Array(await blob.arrayBuffer()));
      o.onProgress((i + 1) / times.length);
    }
    return buildPack({ width: size.width, height: size.height, fps: PACK_LIMITS.fps, frames: jpegs.length }, jpegs);
  } finally {
    video.removeAttribute('src'); video.load(); video.remove();
    URL.revokeObjectURL(url);
  }
}
