/**
 * The phone page for mapping the lights (/mapping). For now it holds the marker test: turn every
 * string dark, find the battery markers the camera can see, show their colours, and save the
 * colour picture so the detection can be tuned from real footage.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FrameAverager, findDots, type Dot } from '@xmas/engine/mapping';
import { api } from '../api';
import { openCamera, stopCamera, videoSource } from '../mapping/capture';
import { applyBaseControls, DEFAULT_CAMERA, listBackCameras, type BackCamera } from '../mapping/cameraControl';
import { CAMERA_STOPPED, cameraProblem, DARK_SECONDS, describeDots, dotLine, PICTURES, pickWidest, pictureSaver, RING, SETTLE_MS } from './trial';

type Camera = { kind: 'opening' } | { kind: 'ready'; label: string } | { kind: 'error'; message: string };
interface Found { width: number; height: number; rgba: Uint8ClampedArray; dots: Dot[]; camera: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
class CameraStopped extends Error {}
/** How long to wait for the camera's pictures before giving up. */
const PICTURES_TIMEOUT_MS = 8000;

/** Average `count` pictures from the live camera, at the size the decoder works on. */
function takePictures(video: HTMLVideoElement, count: number): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  return new Promise((resolve, reject) => {
    const source = videoSource(video);
    const avg = new FrameAverager(source.width, source.height);
    const timer = setTimeout(() => { stop(); reject(new CameraStopped(CAMERA_STOPPED)); }, PICTURES_TIMEOUT_MS);
    const stop = source.start((_t, data) => {
      if (!('rgba' in data) || avg.count >= count) return;
      avg.add(new Uint8ClampedArray(data.rgba));
      if (avg.count >= count) { clearTimeout(timer); stop(); resolve({ width: source.width, height: source.height, rgba: avg.result() }); }
    });
  });
}

function drawFound(canvas: HTMLCanvasElement, f: Found, rings: boolean) {
  canvas.width = f.width; canvas.height = f.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(f.rgba), f.width, f.height), 0, 0);
  if (!rings) return;
  const unit = Math.max(f.width, f.height) / 1280;
  ctx.lineWidth = 2 * unit; ctx.font = `${Math.round(22 * unit)}px system-ui, sans-serif`; ctx.textBaseline = 'middle';
  f.dots.forEach((d, i) => {
    const r = Math.max(12 * unit, Math.sqrt(d.size / Math.PI) * 2.2);
    ctx.strokeStyle = RING[d.colour]; ctx.fillStyle = RING[d.colour];
    ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.fillText(String(i + 1), d.x + r + 4 * unit, d.y);
  });
}

export function MappingPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const darkRef = useRef(false);
  const [camera, setCamera] = useState<Camera>({ kind: 'opening' });
  const [cameras, setCameras] = useState<BackCamera[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null); // null until the first camera is open
  const [busy, setBusy] = useState<'finding' | 'saving' | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Open the camera: the widest back camera by default, zoomed out as far as it goes.
  useEffect(() => {
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;
    setCamera({ kind: 'opening' });
    (async () => {
      try {
        const stream = await openCamera(video, { deviceId: deviceId ?? '', fps: 30 });
        if (cancelled) { stopCamera(stream); return; }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0]!;
        // iOS ends the camera when the phone is locked or Safari goes to the background: say so, and Try again reopens it.
        track.addEventListener('ended', () => { if (!cancelled && streamRef.current === stream) setCamera({ kind: 'error', message: CAMERA_STOPPED }); });
        await applyBaseControls(track, { ...DEFAULT_CAMERA, zoomOut: true });
        const list = await listBackCameras();
        if (cancelled) return;
        setCameras(list);
        // The first time, switch to the ultra wide camera if the phone lists one.
        const widest = pickWidest(list);
        if (deviceId === null && widest && track.getSettings().deviceId !== widest) { setDeviceId(widest); return; }
        const zoom = (track.getSettings() as { zoom?: number }).zoom;
        setCamera({ kind: 'ready', label: `${track.label || 'Camera'}${zoom !== undefined ? `@${zoom}` : ''}` });
      } catch (e) { if (!cancelled) setCamera({ kind: 'error', message: cameraProblem(e) }); }
    })();
    return () => { cancelled = true; stopCamera(streamRef.current); streamRef.current = null; };
  }, [deviceId, attempt]);

  // The lights must never stay dark because this page was closed part-way.
  const lightsBack = useCallback(() => { if (!darkRef.current) return; darkRef.current = false; void api.mappingDark(0).catch(() => {}); }, []);
  useEffect(() => {
    window.addEventListener('pagehide', lightsBack);
    return () => { window.removeEventListener('pagehide', lightsBack); lightsBack(); };
  }, [lightsBack]);

  useEffect(() => { if (found && canvasRef.current) drawFound(canvasRef.current, found, true); }, [found]);

  const find = async () => {
    const video = videoRef.current;
    if (!video || camera.kind !== 'ready') return;
    // Don't turn the house dark for a camera that has stopped.
    if (streamRef.current?.getVideoTracks()[0]?.readyState !== 'live' || video.readyState < 2) { setCamera({ kind: 'error', message: CAMERA_STOPPED }); return; }
    setBusy('finding'); setProblem(null); setSaved(null); setFound(null);
    try {
      darkRef.current = true;
      await api.mappingDark(DARK_SECONDS);
      await sleep(SETTLE_MS);
      const p = await takePictures(video, PICTURES);
      setFound({ ...p, dots: findDots(p.rgba, p.width, p.height), camera: camera.label });
    } catch (e) {
      if (e instanceof CameraStopped) setCamera({ kind: 'error', message: e.message });
      else setProblem((e as Error).message || 'That didn’t work. Try again.');
    } finally { lightsBack(); setBusy(null); }
  };

  // One saver per found picture: a second press after a failure carries on where the first stopped.
  const saver = useMemo(() => found && pictureSaver({
    picture: async () => {
      const canvas = document.createElement('canvas');
      drawFound(canvas, found, false);
      const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      if (!jpeg) throw new Error('This browser could not make the picture file.');
      return (await api.saveSnapshot(jpeg, 'marker-test')).file;
    },
    dots: async (file) => { await api.saveSnapshotDots(file, { width: found.width, height: found.height, camera: found.camera, dots: found.dots }); },
  }), [found]);

  const save = async () => {
    if (!saver) return;
    setBusy('saving'); setProblem(null);
    try {
      setSaved(await saver());
    } catch (e) { setProblem((e as Error).message || 'Saving didn’t work. Try again.'); }
    finally { setBusy(null); }
  };

  return (
    <main className="mp">
      <h1>Map lights</h1>
      <h2>Marker test</h2>
      <div className="mp-view">
        <video ref={videoRef} playsInline muted autoPlay className={found ? 'mp-hidden' : ''} />
        {found && <canvas ref={canvasRef} aria-label="The picture with the dots that were found" />}
        {camera.kind === 'opening' && <p className="mp-over">Opening the camera…</p>}
        {camera.kind === 'error' && (
          <div className="mp-over" role="alert">
            <p>{camera.message}</p>
            <button className="mp-btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          </div>
        )}
      </div>
      {cameras.length > 1 && (
        <label className="mp-row">Camera
          <select value={deviceId ?? ''} disabled={busy !== null} onChange={(e) => { setFound(null); setSaved(null); setDeviceId(e.target.value); }}>
            {!cameras.some((c) => c.deviceId === (deviceId ?? '')) && <option value="">Default camera</option>}
            {cameras.map((c) => <option key={c.deviceId} value={c.deviceId}>{c.label}</option>)}
          </select>
        </label>
      )}
      <button className="mp-btn mp-main" disabled={busy !== null || camera.kind !== 'ready'} onClick={find}>
        {busy === 'finding' ? 'Lights off… hold still' : 'Lights off, find markers'}
      </button>
      {found && !busy && <button className="mp-btn mp-ghost" onClick={() => { setFound(null); setSaved(null); }}>Back to the live picture</button>}
      {problem && <p className="mp-problem" role="alert">{problem}</p>}
      {found && (
        <section aria-live="polite">
          <p className="mp-summary">{describeDots(found.dots)}</p>
          {found.dots.length === 0 && <p className="mp-hint">Check that the markers are lit and in the picture, then try again.</p>}
          <ul className="mp-dots">
            {found.dots.map((d, i) => <li key={i}><span className="mp-swatch" style={{ background: RING[d.colour] }} />{dotLine(d, i)}</li>)}
          </ul>
          <button className="mp-btn" disabled={busy !== null || saved !== null} onClick={save}>{busy === 'saving' ? 'Saving…' : 'Save this picture'}</button>
          {saved && <p className="mp-hint">Saved as {saved}</p>}
        </section>
      )}
    </main>
  );
}
