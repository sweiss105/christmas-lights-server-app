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
const aborted = () => new DOMException('Cancelled', 'AbortError');

function once(el: HTMLVideoElement, ok: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { el.removeEventListener(ok, onOk); el.removeEventListener('error', onErr); signal.removeEventListener('abort', onAbort); };
    const onOk = () => { done(); resolve(); };
    const onErr = () => { done(); reject(new Error(FAIL_LOAD)); };
    const onAbort = () => { done(); reject(aborted()); };
    el.addEventListener(ok, onOk);
    el.addEventListener('error', onErr);
    signal.addEventListener('abort', onAbort);
  });
}

/** Play a video file frame by frame in the browser and pack it as small JPEGs (a video pack). */
export async function convertVideo(file: File, o: { quality: 'standard' | 'high'; signal: AbortSignal; onProgress(f: number): void }): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  try {
    const loaded = once(video, 'loadeddata', o.signal);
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
    for (let i = 0; i < times.length; i++) {
      if (o.signal.aborted) throw aborted();
      const seeked = once(video, 'seeked', o.signal);
      video.currentTime = Math.min(times[i]!, Math.max(0, duration - 0.001));
      await seeked;
      ctx.drawImage(video, 0, 0, size.width, size.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) throw new Error("This browser couldn't make a picture from the video.");
      jpegs.push(new Uint8Array(await blob.arrayBuffer()));
      o.onProgress((i + 1) / times.length);
    }
    return buildPack({ width: size.width, height: size.height, fps: PACK_LIMITS.fps, frames: jpegs.length }, jpegs);
  } finally {
    video.removeAttribute('src'); video.load();
    URL.revokeObjectURL(url);
  }
}
