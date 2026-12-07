/** The /mapping page's wording and small decisions, kept apart from the screen so they can be tested. */
import type { Dot, MarkerColour } from '@xmas/engine/mapping';
import type { BackCamera } from '../mapping/cameraControl';

/** Wait after the lights go dark before taking pictures: the lights fade and the camera re-adjusts. */
export const SETTLE_MS = 1500;
/** Pictures averaged into the one that is searched for dots. */
export const PICTURES = 30;
export const DARK_SECONDS = 20;

const ORDER: MarkerColour[] = ['blue', 'green', 'red', 'white', 'yellow', 'unknown'];

/** "5 dots: 2 blue, 1 green, 1 red, 1 white" (colours A–Z, unknown last). */
export function describeDots(dots: Dot[]): string {
  if (!dots.length) return 'No dots found.';
  const parts = ORDER.map((c) => [c, dots.filter((d) => d.colour === c).length] as const).filter(([, n]) => n > 0).map(([c, n]) => `${n} ${c}`);
  return `${dots.length} ${dots.length === 1 ? 'dot' : 'dots'}: ${parts.join(', ')}`;
}

/** One line per dot: its number on the picture, colour and how bright the camera saw it. */
export function dotLine(d: Dot, index: number): string {
  const bright = d.peak >= 200 ? 'bright' : d.peak < 90 ? 'dim' : 'medium';
  return `${index + 1} ${d.colour} · ${bright}${d.burnt > 0.3 ? ' · burnt out' : ''}`;
}

export function cameraProblem(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError') return 'The camera is blocked. Allow it for this site in Safari’s settings, then try again.';
  if (name === 'NotFoundError') return 'No camera found on this device.';
  return e instanceof Error && e.message ? e.message : 'The camera could not be opened.';
}

/** Shown with Try again when the camera stops after it was open (the phone was locked, Safari went to the background). */
export const CAMERA_STOPPED = 'The camera stopped. That happens when the phone is locked or Safari is in the background.';

/** The ultra wide camera if the phone lists one; otherwise '' (the default back camera, zoomed out). */
export function pickWidest(cameras: BackCamera[]): string {
  return cameras.find((c) => /ultra ?wide/i.test(c.label))?.deviceId ?? '';
}

/** Ring colour for a dot on the picture. */
export const RING: Record<MarkerColour, string> = { red: '#ff5a4d', green: '#4ddc6a', blue: '#5aa2ff', yellow: '#ffd84d', white: '#ffffff', unknown: '#9aa3b2' };

/**
 * Saving a found picture is two uploads: the picture, then its dots. If the dots fail, pressing Save
 * again must not upload the picture a second time, so the file name is kept between tries.
 */
export function pictureSaver(io: { picture: () => Promise<string>; dots: (file: string) => Promise<void> }): () => Promise<string> {
  let file: string | null = null;
  return async () => {
    file ??= await io.picture();
    await io.dots(file);
    return file;
  };
}
